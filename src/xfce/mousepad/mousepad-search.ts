// Mousepad 0.7.0 e9b6bebf, the search part of mousepad/mousepad-document.c
// (lines 186-277 and 640-1087, MousepadSearchFlags of mousepad-document.h)
// and mousepad_window_search_completed of mousepad-window.c (4258-4363).
// SPDX-License-Identifier: GPL-2.0-or-later
// DOM-free: the search contexts of a document's GtkSourceBuffer and the
// "search-completed" bookkeeping. The widgets are in mousepad-search-bar.view.ts,
// mousepad-replace-dialog.view.ts and mousepad-window-search.view.ts.
import {GObject} from '../../vgtk/object';
import type {GtkTextIter} from '../../vgtk/widgets/textBuffer';
import {GtkSourceBuffer} from './gtksourceview/gtksourcebuffer';
import {GtkSourceSearchContext,type SearchResult} from './gtksourceview/gtksourcesearchcontext';
import {gRegexCheckReplacement} from './gtksourceview/gregex';
import {SEARCH_SETTING,SEARCH_BIND_GET,type MousepadSearchSettings} from './mousepad-search-settings';

// MousepadSearchFlags
export const MOUSEPAD_SEARCH_FLAGS={
	ENTIRE_AREA:1<<0,
	AREA_SELECTION:1<<1,
	AREA_ALL_DOCUMENTS:1<<2,
	ITER_SEL_START:1<<3,
	ITER_SEL_END:1<<4,
	DIR_FORWARD:1<<5,
	DIR_BACKWARD:1<<6,
	WRAP_AROUND:1<<7,
	ACTION_SELECT:1<<8,
	ACTION_REPLACE:1<<9,
	ACTION_NONE:1<<10,
} as const;
const F=MOUSEPAD_SEARCH_FLAGS;

// g_strcmp0: NULL sorts before every string, "" included
export const gStrcmp0=(a:string|null,b:string|null):number=>a===b?0:a===null?-1:b===null?1:a<b?-1:1;

// the classic scheme's search-match style: a color-scheme of 'none' makes
// mousepad-view.c fall back to "classic" (mousepad-view.c:240); the port
// applies no other style scheme yet
export const MOUSEPAD_SEARCH_MATCH_STYLE={background:'#FFFF00'};

// mousepad_object_set_data on the search context: the second stage data
interface StageData {flags:number;replace:string;found:boolean;start:number;end:number}
// mousepad-document.c INIT, VISIBLE, HIDDEN
const SearchState={INIT:0,VISIBLE:1,HIDDEN:2} as const;

// The search part of a MousepadDocument; emits "search-completed"
// (cur_match, n_matches, search string, flags)
export class MousepadDocumentSearch extends GObject{
	readonly searchContext:GtkSourceSearchContext;
	private selectionBuffer:GtkSourceBuffer|null=null;
	private selectionContext:GtkSourceSearchContext|null=null;
	private prevSearchState:number=SearchState.INIT;
	private searchId:ReturnType<typeof setTimeout>|undefined;
	private curMatch=0;
	private readonly data=new Map<GtkSourceSearchContext,StageData>();
	private readonly unbind:(()=>void)[]=[];
	private visibleUnbind:(()=>void)[]=[];
	private endless:{buffer:number[];context:number}|null=null;
	private readonly handlers:number[];
	private finished=false;
	private abort=new AbortController();
	constructor(readonly buffer:GtkSourceBuffer,private readonly settings:MousepadSearchSettings,searchWidgetVisible:boolean){
		super();
		// mousepad_document_init
		this.searchContext=new GtkSourceSearchContext(buffer,null);
		this.searchContext.setMatchStyle(MOUSEPAD_SEARCH_MATCH_STYLE);
		const searchSettings=this.searchContext.getSettings();
		// "regex-enabled" is bound only while a search widget is visible
		this.unbind.push(
			settings.bind(SEARCH_SETTING.WRAP_AROUND,searchSettings,'wrap-around',SEARCH_BIND_GET),
			settings.bind(SEARCH_SETTING.MATCH_CASE,searchSettings,'case-sensitive',SEARCH_BIND_GET),
			settings.bind(SEARCH_SETTING.MATCH_WHOLE_WORD,searchSettings,'at-word-boundaries',SEARCH_BIND_GET),
		);
		this.searchContext.connect('notify::occurrences-count',()=>this.emitSearchSignal(this.searchContext));
		this.handlers=[buffer.connect('notify::cursor-position',()=>this.notifyCursorPosition())];
		// mousepad_document_hierarchy_changed
		if(searchWidgetVisible)this.searchContext.setBufferHandlersBlocked(true);
		this.searchWidgetVisible(searchWidgetVisible);
	}
	// mousepad_document_notify_cursor_position: clear the search index
	private notifyCursorPosition():void{
		if(this.curMatch!==0){
			this.curMatch=0;
			this.searchContext.notify('occurrences-count');
		}
	}
	// mousepad_document_search_completed_idle
	private searchCompletedIdle(context:GtkSourceSearchContext):void{
		const buffer=this.buffer;
		const data=this.data.get(context)!;
		let flags=data.flags;
		const replace=data.replace;
		const string=context.getSettings().getSearchText();
		const contextBuffer=context.getBuffer()!;
		const start=contextBuffer.getIterAtOffset(data.start),end=contextBuffer.getIterAtOffset(data.end);
		const iter=this.selectionIter(flags);
		if(data.found&&flags&F.ACTION_SELECT&&!(flags&F.AREA_SELECTION)){
			buffer.selectRange(start,end);
			this.curMatch=context.getOccurrencePosition(start,end);
		}else if(flags&F.ACTION_REPLACE){
			if(data.found&&!(flags&F.ENTIRE_AREA)){
				// replace the selected occurrence and select the next one
				context.replace(start,end,replace,-1);
				flags|=F.ACTION_SELECT;
				flags&=~F.ACTION_REPLACE;
				this.search(string,null,flags);
			}else if(flags&F.ENTIRE_AREA){
				context.replaceAll(replace,-1);
				if(flags&F.AREA_SELECTION){
					// replace the selection with the text of the virtual selection buffer
					const selection=this.selectionBuffer!;
					const selectedText=selection.getText(selection.getStartIter(),selection.getEndIter(),false);
					const [s,e]=buffer.getSelectionBounds()??[iter,iter.copy()];
					buffer.beginUserAction();
					try{buffer.delete(s,e);buffer.insert(s,selectedText,-1);}
					finally{buffer.endUserAction();}
				}
			}
		}
		// deselect the previous result when the new search fails or the field is reset
		else if(!(flags&F.ACTION_NONE)&&!(flags&F.AREA_SELECTION))buffer.placeCursor(iter);
		// a failed silent search, e.g. after an entry change, resets the index
		else this.curMatch=0;
		// force the signal: Mousepad settings may change without GtkSourceView ones
		if(context.getOccurrencesCount()!==-1)context.notify('occurrences-count');
		this.searchId=undefined;
	}
	private selectionIter(flags:number):GtkTextIter{
		const insert=this.buffer.getIterAtMark(this.buffer.getInsert());
		const bounds=this.buffer.getSelectionBounds()??[insert,insert.copy()];
		return flags&F.ITER_SEL_START?bounds[0]:bounds[1];
	}
	// mousepad_document_search_completed: the async callback
	private searchCompleted(context:GtkSourceSearchContext,result:SearchResult):void{
		if(this.finished)return;
		const data=this.data.get(context)!;
		data.found=result.found;
		data.start=result.matchStart?.getOffset()??0;
		data.end=result.matchEnd?.getOffset()??0;
		if(this.searchId!==undefined)clearTimeout(this.searchId);
		// first leave the async callback, then run as soon as possible
		this.searchId=setTimeout(()=>this.searchCompletedIdle(context),0);
	}
	// mousepad_document_search
	search(string:string|null,replace:string|null,flags:number):void{
		let iter=this.selectionIter(flags);
		let context:GtkSourceSearchContext;
		if(flags&F.AREA_SELECTION){
			// search inside a virtual selection buffer
			if(this.selectionBuffer===null){
				this.selectionBuffer=new GtkSourceBuffer();
				this.selectionContext=new GtkSourceSearchContext(this.selectionBuffer,null);
				const ctx=this.selectionContext;
				ctx.connect('notify::occurrences-count',()=>this.emitSearchSignal(ctx));
				ctx.setHighlight(false);
			}
			const insert=this.buffer.getIterAtMark(this.buffer.getInsert());
			const [s,e]=this.buffer.getSelectionBounds()??[insert,insert.copy()];
			this.selectionBuffer.setText(this.buffer.getText(s,e,false));
			iter=this.selectionBuffer.getStartIter();
			context=this.selectionContext!;
			const settings=context.getSettings(),documentSettings=this.searchContext.getSettings();
			settings.setCaseSensitive(documentSettings.getCaseSensitive());
			settings.setAtWordBoundaries(documentSettings.getAtWordBoundaries());
			settings.setRegexEnabled(documentSettings.getRegexEnabled());
		}else context=this.searchContext;
		const settings=context.getSettings();
		settings.setSearchText(string);
		// always true for the search bar, bound to GSettings otherwise
		settings.setWrapAround(!!(flags&F.WRAP_AROUND)||this.settings.getBoolean(SEARCH_SETTING.WRAP_AROUND));
		let reference='';
		if(settings.getRegexEnabled()){
			context.setHighlight(false);
			// make gtk_source_search_context_replace_all() always use
			// g_regex_replace(), see gtksourceview issue 172
			if(replace!==null&&flags&F.ACTION_REPLACE&&flags&F.ENTIRE_AREA){
				try{if(!gRegexCheckReplacement(replace).hasReferences)reference='\\g<MousepadReservedName>';}
				catch{/* g_regex_check_replacement failed: no reference added */}
			}
		}
		this.data.set(context,{flags,replace:replace===null?reference:reference+replace,found:false,start:0,end:0});
		const signal=this.abort.signal;
		const task=flags&F.DIR_BACKWARD?context.backwardAsync(iter,signal):context.forwardAsync(iter,signal);
		task.then(result=>this.searchCompleted(context,result),error=>{
			// G_IO_ERROR_CANCELLED: a newer search replaced this one
			if((error as {name?:string})?.name!=='AbortError')console.warn(error);
		});
	}
	// mousepad_document_emit_search_signal
	private emitSearchSignal(context:GtkSourceSearchContext):void{
		const flags=this.data.get(context)?.flags??0;
		this.emit('search-completed',this.curMatch,context.getOccurrencesCount(),context.getSettings().getSearchText(),flags);
	}
	private scanningStarted=()=>this.searchContext.setHighlight(false);
	// mousepad_document_prevent_endless_scanning: no highlight while a
	// regex scan runs (gtksourceview issue 164)
	private preventEndlessScanning(visible:boolean):void{
		if(visible&&this.settings.getBoolean(SEARCH_SETTING.HIGHLIGHT_ALL)&&this.settings.getBoolean(SEARCH_SETTING.ENABLE_REGEX)){
			if(this.endless)return;
			this.endless={
				buffer:[this.buffer.connect('insert-text',this.scanningStarted),this.buffer.connect('delete-range',this.scanningStarted)],
				context:this.searchContext.connect('notify::occurrences-count',()=>this.searchContext.setHighlight(true)),
			};
		}else{
			if(this.endless){
				for(const id of this.endless.buffer)this.buffer.disconnect(id);
				this.searchContext.disconnect(this.endless.context);
				this.endless=null;
			}
			this.searchContext.setHighlight(this.settings.getBoolean(SEARCH_SETTING.HIGHLIGHT_ALL));
		}
	}
	// mousepad_document_search_widget_visible
	searchWidgetVisible(visible:boolean):void{
		const searchSettings=this.searchContext.getSettings();
		if(visible&&this.prevSearchState!==SearchState.VISIBLE){
			this.prevSearchState=SearchState.VISIBLE;
			this.searchContext.setBufferHandlersBlocked(false);
			this.preventEndlessScanning(visible);
			const again=()=>this.preventEndlessScanning(true);
			this.visibleUnbind=[
				this.settings.watch(SEARCH_SETTING.HIGHLIGHT_ALL,again),
				this.settings.watch(SEARCH_SETTING.ENABLE_REGEX,again),
				this.settings.bind(SEARCH_SETTING.HIGHLIGHT_ALL,this.searchContext,'highlight',SEARCH_BIND_GET),
				this.settings.bind(SEARCH_SETTING.ENABLE_REGEX,searchSettings,'regex-enabled',SEARCH_BIND_GET),
			];
		}else if(!visible&&this.prevSearchState!==SearchState.HIDDEN){
			this.prevSearchState=SearchState.HIDDEN;
			this.searchContext.setBufferHandlersBlocked(true);
			this.preventEndlessScanning(visible);
			for(const unbind of this.visibleUnbind.splice(0))unbind();
			this.searchContext.setHighlight(false);
			searchSettings.setRegexEnabled(false);
		}
	}
	override dispose():void{
		if(this.finished)return;
		this.finished=true;
		this.abort.abort();
		if(this.searchId!==undefined)clearTimeout(this.searchId);
		this.preventEndlessScanning(false);
		for(const unbind of [...this.unbind.splice(0),...this.visibleUnbind.splice(0)])unbind();
		for(const id of this.handlers)this.buffer.disconnect(id);
		this.searchContext.dispose();
		this.selectionContext?.dispose();
		this.selectionBuffer?.dispose();
		super.dispose();
	}
}

// The static state of mousepad_window_search_completed: the multi-document
// results collected for the replace dialog
export class MousepadSearchResults{
	private documents:unknown[]=[];
	private nMatchesDocs:number[]=[];
	private multiString:string|null=null;
	private nMatches=0;
	// returns the total once every open document has a result, else null
	collect(document:unknown,nMatchesDoc:number,string:string|null,flags:number,open:readonly unknown[]):number|null{
		if(gStrcmp0(this.multiString,string)!==0){
			if(!(flags&F.AREA_ALL_DOCUMENTS))return null;
			this.multiString=string;
			this.documents=[];this.nMatchesDocs=[];this.nMatches=0;
		}
		// remove obsolete document results
		for(let i=this.documents.length-1;i>=0;i--)if(!open.includes(this.documents[i])){
			this.nMatches-=this.nMatchesDocs[i];
			this.documents.splice(i,1);this.nMatchesDocs.splice(i,1);
		}
		const index=this.documents.indexOf(document);
		if(index>=0){
			this.nMatches+=nMatchesDoc-this.nMatchesDocs[index];
			this.nMatchesDocs[index]=nMatchesDoc;
		}else{
			this.documents.unshift(document);this.nMatchesDocs.unshift(nMatchesDoc);
			this.nMatches+=nMatchesDoc;
		}
		return this.documents.length<open.length?null:this.nMatches;
	}
}

// the "%d of %d match" / "%d match" label of the search bar and the replace
// dialog, with the plural forms of ngettext for the C locale
export function mousepadSearchHitsLabel(curMatch:number,nMatches:number):string{
	const plural=nMatches!==1;
	return curMatch!==0?curMatch+' of '+nMatches+(plural?' matches':' match'):nMatches+(plural?' matches':' match');
}
