// Mousepad 0.7.0 e9b6bebf, mousepad/mousepad-replace-dialog.c.
// SPDX-License-Identifier: GPL-2.0-or-later
// The Find and Replace dialog. Signal: "search" (flags, search string,
// replace string). Not built: the spinner (vgtk has no GtkSpinner) and the
// fake "99999 of 99999 matches" label mousepad_replace_dialog_post_init sets
// to give the dialog its final width before it is shown.
import {GtkDialog} from '../../vgtk/widgets/window';
import {GtkBox} from '../../vgtk/widgets/box';
import {GtkButton} from '../../vgtk/widgets/button';
import {GtkImage} from '../../vgtk/widgets/image';
import {GtkCheckButton} from '../../vgtk/widgets/checkButton';
import {GtkLabel} from '../../vgtk/widgets/label';
import {GtkComboBoxText} from '../../vgtk/widgets/misc';
import type {GtkEntry} from '../../vgtk/widgets/entry';
import type {GtkTextBuffer} from '../../vgtk/widgets/textBuffer';
import {MOUSEPAD_SEARCH_FLAGS as F,gStrcmp0,mousepadSearchHitsLabel} from './mousepad-search';
import {SEARCH_SETTING,type MousepadSearchSettings,type SearchSettingKey} from './mousepad-search-settings';
import {mousepadHistorySearchFillBox,mousepadUtilEntryError} from './mousepad-search-bar.view';

// mousepad-dialogs.h dialog responses
export const MOUSEPAD_RESPONSE={CANCEL:0,CLEAR:1,CLOSE:2,DONT_SAVE:3,ENTRY_CHANGED:4,FIND:5,REVERSE_FIND:6,JUMP_TO:7,OK:8,OVERWRITE:9,RELOAD:10,REPLACE:11,SAVE:12,SAVE_AS:13} as const;
const IN_SELECTION=0,IN_DOCUMENT=1,IN_ALL_DOCUMENTS=2;
const DIRECTION_UP=0;

// mousepad_util_image_button
function imageButton(dialog:GtkDialog,icon:string,label:string,response:number):GtkButton{
	const button=dialog.addButton(label,response);
	button.setProperty('image',new GtkImage({'icon-name':icon,'pixel-size':16,visible:true}));
	return button;
}

export class MousepadReplaceDialog extends GtkDialog{
	readonly searchBox:GtkComboBoxText;
	readonly replaceBox:GtkComboBoxText;
	readonly searchEntry:GtkEntry;
	readonly replaceEntry:GtkEntry;
	private readonly findButton:GtkButton;
	private readonly replaceButton:GtkButton;
	private readonly hitsLabel:GtkLabel;
	private readonly unbind:(()=>void)[]=[];
	private bufferHandlers:{buffer:GtkTextBuffer;ids:number[]}|null=null;
	private idles=new Set<ReturnType<typeof setTimeout>>();
	// mousepad_replace_dialog_init
	constructor(private readonly settings:MousepadSearchSettings){
		super({title:'Find and Replace','default-width':420,'destroy-with-parent':true,visible:true});
		Object.assign(this.getActionArea().element.style,{padding:'6px 10px 10px 10px',boxSizing:'border-box'});
		this.connect('response',(_d,id:number)=>this.onResponse(id));
		// dialog buttons
		this.findButton=imageButton(this,'edit-find','_Find',MOUSEPAD_RESPONSE.FIND);
		this.findButton.setProperty('can-default',true);
		this.replaceButton=imageButton(this,'edit-find-replace','_Replace',MOUSEPAD_RESPONSE.REPLACE);
		imageButton(this,'window-close','_Close',MOUSEPAD_RESPONSE.CLOSE);
		this.setDefaultResponse(MOUSEPAD_RESPONSE.FIND);
		// main vertical box
		const vbox=new GtkBox({orientation:'vertical',spacing:4,visible:true});
		this.getContentArea().packStart(vbox,true,true,6);
		const row=(expand:boolean)=>{
			const hbox=new GtkBox({orientation:'horizontal',spacing:8,'margin-start':6,'margin-end':6,visible:true});
			vbox.packStart(hbox,expand,expand);return hbox;
		};
		// GtkSizeGroup (GTK_SIZE_GROUP_HORIZONTAL) of the three row labels
		const sized:GtkLabel[]=[];
		const label=(text:string)=>{const l=new GtkLabel({label:text,'use-underline':true,xalign:0,yalign:0.5,visible:true});sized.push(l);return l;};
		// search string
		let hbox=row(true);
		let l=label('_Search for:');hbox.packStart(l,false,false);
		this.searchBox=new GtkComboBoxText({'has-entry':true,visible:true});
		Object.assign(this.searchBox.element.style,{minWidth:'0',maxWidth:'100%'});
		mousepadHistorySearchFillBox(this.searchBox,settings.getSearchHistory('search'));
		hbox.packStart(this.searchBox,true,true);l.setMnemonicWidget(this.searchBox);
		this.searchEntry=this.searchBox.getChild()!;
		Object.assign(this.searchEntry.element.style,{minWidth:'0',maxWidth:'100%'});
		Object.assign(this.searchEntry.input.style,{minWidth:'0',width:'100%'});
		this.searchEntry.connect('changed',()=>this.entryChanged());
		// bind the find and replace sensitivity to the search text length
		const sensitivity=()=>{const on=this.searchEntry.getText().length>0;this.findButton.setSensitive(on);this.replaceButton.setSensitive(on);};
		this.searchEntry.connect('notify::text',sensitivity);sensitivity();
		// replace string
		hbox=row(true);
		l=label('Replace _with:');hbox.packStart(l,false,false);
		this.replaceBox=new GtkComboBoxText({'has-entry':true,visible:true});
		Object.assign(this.replaceBox.element.style,{minWidth:'0',maxWidth:'100%'});
		mousepadHistorySearchFillBox(this.replaceBox,settings.getSearchHistory('replace'));
		hbox.packStart(this.replaceBox,true,true);l.setMnemonicWidget(this.replaceBox);
		this.replaceEntry=this.replaceBox.getChild()!;
		Object.assign(this.replaceEntry.element.style,{minWidth:'0',maxWidth:'100%'});
		Object.assign(this.replaceEntry.input.style,{minWidth:'0',width:'100%'});
		// search direction
		hbox=row(true);
		l=label('Search _direction:');hbox.packStart(l,false,false);
		const direction=new GtkComboBoxText({visible:true});
		hbox.packStart(direction,false,false);l.setMnemonicWidget(direction);
		direction.appendText('Up');direction.appendText('Down');
		this.bindSetting(SEARCH_SETTING.DIRECTION,direction,'active');
		// wrap around
		const wrap=new GtkCheckButton({label:'_Wrap around','use-underline':true,visible:true});
		hbox.packStart(wrap,false,false);
		this.bindSetting(SEARCH_SETTING.WRAP_AROUND,wrap,'active');
		for(const [text,key] of [['Match _case',SEARCH_SETTING.MATCH_CASE],['_Match whole word',SEARCH_SETTING.MATCH_WHOLE_WORD],['Regular e_xpression',SEARCH_SETTING.ENABLE_REGEX]] as [string,SearchSettingKey][]){
			const check=new GtkCheckButton({label:text,'use-underline':true,'margin-start':6,'margin-end':6,visible:true});
			vbox.packStart(check,false,false);
			this.bindSetting(key,check,'active');
		}
		// the replace all options
		hbox=row(false);
		const all=new GtkCheckButton({label:'Replace _all in:','use-underline':true,visible:true});
		hbox.packStart(all,false,false);
		const location=new GtkComboBoxText({visible:true});
		hbox.packStart(location,false,false);
		location.appendText('Selection');location.appendText('Document');location.appendText('All Documents');
		// mousepad_replace_dialog_update_label
		all.connect('toggled',()=>this.replaceButton.setProperty('label',all.getActive()?'_Replace All':'_Replace'));
		this.bindSetting(SEARCH_SETTING.REPLACE_ALL,all,'active');
		this.bindSetting(SEARCH_SETTING.REPLACE_ALL_LOCATION,location,'active');
		const locationSensitive=()=>location.setSensitive(all.getActive());
		all.connect('notify::active',locationSensitive);locationSensitive();
		// the occurrences label
		this.hitsLabel=new GtkLabel({label:'',visible:true});
		hbox.packStart(this.hitsLabel,false,false);
		// entry keys: Return is "activate", Shift+Return "reverse-activate";
		// the replace entry does not activate the default response
		this.element.addEventListener('keydown',event=>{
			if(event.key!=='Enter'||event.ctrlKey||event.altKey||event.metaKey)return;
			if(event.target===this.searchEntry.input){
				event.preventDefault();event.stopPropagation();
				this.response(event.shiftKey?MOUSEPAD_RESPONSE.REVERSE_FIND:MOUSEPAD_RESPONSE.FIND);
			}else if(event.target===this.replaceEntry.input){event.preventDefault();event.stopPropagation();}
		},true);
		const sizeGroup=()=>{
			for(const s of sized)s.element.style.minWidth='';
			const width=Math.max(...sized.map(s=>s.element.getBoundingClientRect().width));
			if(width>0)for(const s of sized)s.element.style.minWidth=width+'px';
		};
		requestAnimationFrame(sizeGroup);
	}
	// mousepad_replace_dialog_bind_setting
	private bindSetting(key:SearchSettingKey,object:GtkCheckButton|GtkComboBoxText,property:string):void{
		this.unbind.push(this.settings.bind(key,object,property));
		this.unbind.push(this.settings.watch(key,()=>this.settingChanged()));
	}
	// mousepad_replace_dialog_setting_changed: let the search context settings follow first
	private settingChanged():void{
		const id=setTimeout(()=>{this.idles.delete(id);this.entryChanged();},0);
		this.idles.add(id);
	}
	private entryChanged():void{this.response(MOUSEPAD_RESPONSE.ENTRY_CHANGED);}
	// mousepad_replace_dialog_reset_display
	private resetDisplay():void{
		this.hitsLabel.setText('');
		if(!this.searchEntry.getText())mousepadUtilEntryError(this.searchEntry,false);
	}
	private historyInsert(box:GtkComboBoxText,kind:'search'|'replace',text:string):void{
		const index=this.settings.insertHistoryText(kind,text);
		if(index>0){
			box.prepend(text);box.remove(index);
			// always be in box: avoid idx == -1 and idx == history_size
			box.setProperty('active',0);
		}
	}
	// mousepad_replace_dialog_response
	private onResponse(responseId:number):void{
		if(responseId===MOUSEPAD_RESPONSE.CLOSE||responseId<0){this.destroy();return;}
		const searchStr=this.searchEntry.getText(),replaceStr=this.replaceEntry.getText();
		const direction=this.settings.getUint(SEARCH_SETTING.DIRECTION);
		let flags=(direction===DIRECTION_UP)!==(responseId===MOUSEPAD_RESPONSE.REVERSE_FIND)?F.DIR_BACKWARD:F.DIR_FORWARD;
		if(this.settings.getBoolean(SEARCH_SETTING.REPLACE_ALL)){
			const location=this.settings.getUint(SEARCH_SETTING.REPLACE_ALL_LOCATION);
			flags|=F.ENTIRE_AREA;
			if(location===IN_ALL_DOCUMENTS)flags|=F.AREA_ALL_DOCUMENTS;
			else if(location===IN_SELECTION)flags|=F.AREA_SELECTION;
		}
		if(responseId===MOUSEPAD_RESPONSE.FIND||responseId===MOUSEPAD_RESPONSE.REVERSE_FIND){
			this.historyInsert(this.searchBox,'search',searchStr);
			flags|=F.ACTION_SELECT;
			flags|=flags&F.DIR_BACKWARD?F.ITER_SEL_START:F.ITER_SEL_END;
		}else if(responseId===MOUSEPAD_RESPONSE.ENTRY_CHANGED){
			flags|=this.settings.getBoolean(SEARCH_SETTING.INCREMENTAL)?F.ACTION_SELECT:F.ACTION_NONE;
			flags|=flags&F.DIR_BACKWARD?F.ITER_SEL_END:F.ITER_SEL_START;
		}else if(responseId===MOUSEPAD_RESPONSE.REPLACE){
			// even an implicit search goes to the history here
			this.historyInsert(this.searchBox,'search',searchStr);
			this.historyInsert(this.replaceBox,'replace',replaceStr);
			flags|=F.ACTION_REPLACE;
			flags|=flags&F.DIR_BACKWARD?F.ITER_SEL_END:F.ITER_SEL_START;
		}
		this.resetDisplay();
		this.emit('search',flags,searchStr,replaceStr);
	}
	// mousepad_replace_dialog_search_completed
	searchCompleted(curMatch:number,nMatches:number,searchString:string|null,flags:number):void{
		const string=this.searchEntry.getText();
		// a search bar search for another string
		if(gStrcmp0(string,searchString)!==0)return;
		// a partial result of the multi-document mode
		if(this.settings.getBoolean(SEARCH_SETTING.REPLACE_ALL)&&this.settings.getUint(SEARCH_SETTING.REPLACE_ALL_LOCATION)!==IN_DOCUMENT&&!(flags&(F.AREA_SELECTION|F.AREA_ALL_DOCUMENTS)))return;
		if(string){
			mousepadUtilEntryError(this.searchEntry,nMatches===0);
			this.hitsLabel.setText(mousepadSearchHitsLabel(curMatch,nMatches));
		}
	}
	// mousepad_replace_dialog_page_switched
	pageSwitched(newBuffer:GtkTextBuffer):void{
		this.disconnectBuffer();
		const reset=()=>this.resetDisplay();
		this.bufferHandlers={buffer:newBuffer,ids:[newBuffer.connect('insert-text',reset),newBuffer.connect('delete-range',reset)]};
		this.entryChanged();
	}
	private disconnectBuffer():void{
		if(this.bufferHandlers)for(const id of this.bufferHandlers.ids)this.bufferHandlers.buffer.disconnect(id);
		this.bufferHandlers=null;
	}
	// mousepad_replace_dialog_set_text
	setText(text:string):void{
		this.searchEntry.setText(text);
		this.searchEntry.grabFocus();
		this.searchEntry.input.select();
	}
	override destroy():void{
		for(const id of this.idles)clearTimeout(id);
		this.idles.clear();
		this.disconnectBuffer();
		for(const unbind of this.unbind.splice(0))unbind();
		super.destroy();
	}
}
