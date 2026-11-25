// GtkSourceView 4.8.4, gtksourceview/gtksourcesearchcontext.c.
// Copyright (C) 2013-2016 Sebastien Wilmet
// SPDX-License-Identifier: LGPL-2.1-or-later
// Partial translation: settings and public search/replace APIs, found tags,
// non-overlapping occurrence scan, cancellable async navigation.
// Pending: GtkSourceRegion partial/high-priority scanning and invalidation,
// GRegex/PCRE partial matches and complete replacement syntax, Unicode
// casefold, GType dispatch, weak GObject refs and scheme priority handling.
// JS RegExp is a provisional subset, not GLib regex parity.
import {GObject} from '../../../vgtk/object';
import {GtkTextIter, GtkTextTag} from '../../../vgtk/widgets/textBuffer';
import {GtkSourceBuffer} from './gtksourcebuffer';
import {GtkSourceSearchSettings} from './gtksourcesearchsettings';
import {startsExtraNaturalWord,endsExtraNaturalWord} from './gtksourceiter';
import {SourceTextIter} from './textIterAdapter';

interface Occurrence {start:number;end:number;captures?:RegExpExecArray}
export interface SearchResult {found:boolean;hasWrappedAround:boolean;matchStart?:GtkTextIter;matchEnd?:GtkTextIter}
interface ScanState {subject:string;offsets:number[];regex:RegExp;literal:boolean}
const escapeRegex=(s:string)=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const SCAN_BATCH=128;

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
		this.generation++;
		this.clearTask();
		this.occurrences=[];
		if (this.buffer) this.buffer.removeTag(this.foundTag,...this.buffer.getBounds());
	}
	// Use source scalar offsets rather than UTF-16 positions. Invisible text is
	// omitted from the subject as in GTK_TEXT_SEARCH_VISIBLE_ONLY.
	private makeSubject():{subject:string;offsets:number[]} {
		const b=this.buffer!;
		let subject='';
		const offsets:number[]=[];
		for (let i=0;i<b.getCharCount();i++) {
			const iter=b.getIterAtOffset(i);
			if (iter.getTags().some(tag=>tag.getProperty('invisible')===true)) continue;
			const ch=iter.getChar();
			for (let j=0;j<ch.length;j++) offsets.push(i);
			subject+=ch;
		}
		offsets.push(b.getCharCount());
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
	private idleScanNormalSearch():void {
		if (!this.scan||!this.buffer) return;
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
		if (this.idleScan!==undefined||!this.scan) return;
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
		while (this.scan) this.idleScanNormalSearch();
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
		this.scan={...this.makeSubject(),regex:this.regex,literal:!this.settings.getRegexEnabled()};
		this.setProperty('occurrences-count',-1);
		this.buffer.emit('search-start',this);
		this.installIdleScan();
	}
	private setBuffer(buffer:GtkSourceBuffer):void {
		this.bufferHandlers=[
			buffer.connect('insert-text',()=>this.clearTask()),
			buffer.connect('insert-text',()=>this.update(),{after:true}),
			buffer.connect('delete-range',()=>this.clearTask()),
			buffer.connect('delete-range',()=>this.update(),{after:true}),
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
	getOccurrencesCount():number { return this.scan?-1:this.occurrences.length; }
	getOccurrencePosition(start:GtkTextIter,end:GtkTextIter):number {
		if (!this.buffer||this.scan) return -1;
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
		await new Promise<void>(resolve=>setTimeout(resolve,0));
		if (signal?.aborted||generation!==this.taskGeneration||!this.buffer) throw new DOMException('Search cancelled','AbortError');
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
	// Until GtkSourceRegion is translated, synchronous callers scan all.
	updateHighlight(_start:GtkTextIter,_end:GtkTextIter,synchronous:boolean):void {
		if (synchronous) this.finishScan();
		else this.installIdleScan();
	}
}
