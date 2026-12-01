// Mousepad 0.7.0 e9b6bebf, mousepad/mousepad-search-bar.c.
// SPDX-License-Identifier: GPL-2.0-or-later
// The find bar: a GtkToolbar with the search entry and its history, the
// previous and next buttons, the three search option check buttons and the
// occurrences label. Signals: "hide-bar" and "search" (flags, string, null).
// Not built: the overflow menu proxies (vgtk's GtkToolbar has no overflow
// menu) and the spinner (vgtk has no GtkSpinner; the port's search finishes
// in a few idle iterations, see FEATURES.md).
import {GtkToolbar,GtkToolItem,GtkComboBoxText} from '../../vgtk/widgets/misc';
import {GtkBox} from '../../vgtk/widgets/box';
import {GtkButton} from '../../vgtk/widgets/button';
import {GtkImage} from '../../vgtk/widgets/image';
import {GtkCheckButton} from '../../vgtk/widgets/checkButton';
import {GtkLabel} from '../../vgtk/widgets/label';
import type {GtkEntry} from '../../vgtk/widgets/entry';
import type {GtkTextBuffer} from '../../vgtk/widgets/textBuffer';
import {MOUSEPAD_SEARCH_FLAGS as F,gStrcmp0,mousepadSearchHitsLabel} from './mousepad-search';
import {SEARCH_SETTING,type MousepadSearchSettings,type SearchSettingKey} from './mousepad-search-settings';

// gtk_button_new_from_icon_name (icon, GTK_ICON_SIZE_MENU)
export function iconButton(icon:string,properties:Record<string,unknown>={}):GtkButton{
	return new GtkButton({image:new GtkImage({'icon-name':icon,'pixel-size':16,visible:true}),'always-show-image':true,visible:true,...properties});
}
// mousepad_util_entry_error
export function mousepadUtilEntryError(entry:GtkEntry,error:boolean):void{
	if(error)entry.addCssClass('error');else entry.removeCssClass('error');
}
// mousepad_history_search_fill_box
export function mousepadHistorySearchFillBox(box:GtkComboBoxText,history:readonly string[]|null):void{
	if(history===null)return;
	for(const text of history)box.insert(-1,null,text);
}

export class MousepadSearchBar extends GtkToolbar{
	readonly box:GtkComboBoxText;
	readonly entry:GtkEntry;
	private readonly hitsLabel:GtkLabel;
	private readonly unbind:(()=>void)[]=[];
	private bufferHandlers:{buffer:GtkTextBuffer;ids:number[]}|null=null;
	private idle:ReturnType<typeof setTimeout>|undefined;
	// mousepad_search_bar_new and mousepad_search_bar_init
	constructor(private readonly settings:MousepadSearchSettings){
		super({'toolbar-style':'both-horiz','icon-size':'menu'});
		this.addCssClass('mousepad-search-bar');
		// the close button
		const close=iconButton('window-close-symbolic',{relief:'none'});
		close.connect('clicked',()=>this.emit('hide-bar'));
		this.append(close);
		// box for the search entry and its buttons
		const box=new GtkBox({orientation:'horizontal',spacing:0,'margin-end':6,visible:true});
		box.addCssClass('linked');
		this.append(box);
		// the entry field: a combo box with entry whose button is hidden
		this.box=new GtkComboBoxText({'has-entry':true,visible:true});
		for(const button of this.box.element.querySelectorAll<HTMLElement>('button.combo'))button.hidden=true;
		box.packStart(this.box,false,false);
		this.entry=this.box.getChild()!;
		this.entry.connect('changed',()=>this.entryChanged());
		this.entry.connect('activate',()=>this.findNext());
		// recover entry shape after hiding the combo box button
		Object.assign(this.entry.element.style,{borderTopRightRadius:'0',borderBottomRightRadius:'0'});
		// "activate-backward" on Shift+Return, before the entry's "activate"
		this.element.addEventListener('keydown',event=>{
			if(event.key!=='Enter'||!event.shiftKey||event.ctrlKey||event.altKey||event.metaKey||event.target!==this.entry.input)return;
			event.preventDefault();event.stopPropagation();
			this.findPrevious();
		},true);
		// previous and next buttons
		const previous=iconButton('go-up-symbolic',{'can-focus':false,'focus-on-click':false});
		previous.connect('clicked',()=>this.findPrevious());
		box.packStart(previous,false,false);
		const next=iconButton('go-down-symbolic',{'can-focus':false,'focus-on-click':false});
		next.connect('clicked',()=>this.findNext());
		box.packStart(next,false,false);
		// the search option check buttons
		for(const [label,key] of [['Match _case',SEARCH_SETTING.MATCH_CASE],['_Match whole word',SEARCH_SETTING.MATCH_WHOLE_WORD],['Regular e_xpression',SEARCH_SETTING.ENABLE_REGEX]] as [string,SearchSettingKey][]){
			const check=new GtkCheckButton({label,'use-underline':true,visible:true});
			this.unbind.push(settings.bind(key,check,'active'));
			check.connect('toggled',()=>this.settingChanged());
			this.append(check);
		}
		// the occurrences label
		this.hitsLabel=new GtkLabel({label:'',visible:true});
		this.hitsLabel.addCssClass('dim-label');
		this.append(this.hitsLabel,{'margin-start':6});
		// reset the search box history on show and hide
		this.connect('show',()=>mousepadHistorySearchFillBox(this.box,settings.getSearchHistory('search')));
		this.connect('hide',()=>{this.box.removeAll();});
	}
	private append(widget:GtkButton|GtkBox|GtkCheckButton|GtkLabel,properties:Record<string,unknown>={}):void{
		const item=new GtkToolItem({visible:true,...properties});
		item.add(widget);
		this.insert(item,-1);
	}
	// mousepad_search_bar_reset_display
	private resetDisplay():void{
		this.hitsLabel.setText('');
		if(!this.entry.getText())mousepadUtilEntryError(this.entry,false);
	}
	// mousepad_search_bar_find_string
	private findString(flags:number):void{
		// always true when using the search bar
		flags|=F.WRAP_AROUND;
		// always select unless it is a silent search
		if(!(flags&F.ACTION_NONE))flags|=F.ACTION_SELECT;
		const string=this.entry.getText();
		// update the search history in case of an explicit search
		if(!(flags&F.ITER_SEL_START)||!(flags&F.DIR_FORWARD)){
			const index=this.settings.insertHistoryText('search',string);
			if(index>0){
				this.box.prepend(string);
				this.box.remove(index);
				this.box.setProperty('active',0);
			}
		}
		this.resetDisplay();
		this.emit('search',flags,string,null);
	}
	// mousepad_search_bar_search_completed
	searchCompleted(curMatch:number,nMatches:number,searchString:string|null,flags:number):void{
		const string=this.entry.getText();
		// leave the bar unchanged for a replace dialog search of another
		// string, or with area settings irrelevant to the bar
		if(gStrcmp0(string,searchString)!==0||flags&F.AREA_ALL_DOCUMENTS||flags&F.AREA_SELECTION)return;
		if(string){
			mousepadUtilEntryError(this.entry,nMatches===0);
			this.hitsLabel.setText(mousepadSearchHitsLabel(curMatch,nMatches));
		}
	}
	// mousepad_search_bar_entry_changed
	private entryChanged():void{
		let flags=F.ITER_SEL_START|F.DIR_FORWARD;
		if(!this.settings.getBoolean(SEARCH_SETTING.INCREMENTAL))flags|=F.ACTION_NONE;
		this.findString(flags);
	}
	// mousepad_search_bar_setting_changed: let the search context settings
	// follow the Mousepad settings first
	private settingChanged():void{
		this.idle=setTimeout(()=>{this.idle=undefined;this.entryChanged();},0);
	}
	// mousepad_search_bar_focus
	focusEntry():void{
		this.entry.grabFocus();
		this.entry.input.select();
	}
	findNext():void{this.findString(F.ITER_SEL_END|F.DIR_FORWARD);}
	findPrevious():void{this.findString(F.ITER_SEL_START|F.DIR_BACKWARD);}
	// mousepad_search_bar_page_switched
	pageSwitched(newBuffer:GtkTextBuffer,search:boolean):void{
		this.disconnectBuffer();
		const reset=()=>this.resetDisplay();
		this.bufferHandlers={buffer:newBuffer,ids:[newBuffer.connect('insert-text',reset),newBuffer.connect('delete-range',reset)]};
		// run a silent search
		if(search)this.findString(F.ACTION_NONE);
	}
	disconnectBuffer():void{
		if(this.bufferHandlers)for(const id of this.bufferHandlers.ids)this.bufferHandlers.buffer.disconnect(id);
		this.bufferHandlers=null;
	}
	// mousepad_search_bar_set_text
	setText(text:string):void{this.entry.setText(text);}
	override destroy():void{
		if(this.idle!==undefined)clearTimeout(this.idle);
		this.disconnectBuffer();
		for(const unbind of this.unbind.splice(0))unbind();
		super.destroy();
	}
}
