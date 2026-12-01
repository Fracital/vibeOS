// Mousepad 0.7.0 e9b6bebf, mousepad/mousepad-statusbar.c.
// SPDX-License-Identifier: GPL-2.0-or-later
//
// GTK 3 has a GtkEventBox (with no visible window) around the filetype and
// overwrite labels to take their button presses; vgtk has no GtkEventBox,
// so the labels take the tooltip and the button press themselves. The
// press is read from the DOM event, not the widget's button-press-event,
// because the OVR label is insensitive while its event box is not.
import {GtkStatusbar} from '../../vgtk/widgets/misc';
import {GtkBox} from '../../vgtk/widgets/box';
import {GtkLabel} from '../../vgtk/widgets/label';
import {GtkSeparator} from '../../vgtk/widgets/separator';
import type {GtkBin} from '../../vgtk/widgets/container';

export class MousepadStatusbar extends GtkStatusbar{
	// whether overwrite is enabled
	private overwriteEnabled=false;
	// extra labels in the statusbar
	readonly language:GtkLabel;
	readonly encoding:GtkLabel;
	readonly position:GtkLabel;
	readonly overwrite:GtkLabel;
	// mousepad_window_create_statusbar sets the top and bottom margins to 0,
	// against the oversized GTK 3 statusbar padding
	constructor(){
		super({'margin-top':0,'margin-bottom':0});
		// mousepad_statusbar_init: create a new horizontal box
		const box=new GtkBox({orientation:'horizontal',spacing:8,visible:true});
		// reorder the gtk statusbar: the frame (shadow none) gets the box,
		// and the box the message area
		const frame=this.getChildren()[0] as GtkBin;
		const area=this.getMessageArea();
		frame.remove(area);
		frame.add(box);
		box.packStart(area,true,true,0);
		const separator=()=>box.packStart(new GtkSeparator({orientation:'vertical',visible:true}),false,false,0);

		separator();
		// language/filetype
		this.language=new GtkLabel({label:'Filetype: None','tooltip-text':'Choose a filetype',visible:true});
		this.language.element.addEventListener('pointerdown',event=>{if(this.filetypeClicked(event))event.preventDefault();});
		box.packStart(this.language,false,true,0);

		separator();
		// encoding
		this.encoding=new GtkLabel({visible:true});
		box.add(this.encoding);

		separator();
		// line and column numbers
		this.position=new GtkLabel({visible:true});
		box.packStart(this.position,false,true,0);

		separator();
		// overwrite label
		this.overwrite=new GtkLabel({label:'OVR','tooltip-text':'Toggle the overwrite mode',visible:true});
		this.overwrite.element.addEventListener('pointerdown',event=>{if(this.overwriteClicked(event))event.preventDefault();});
		box.packStart(this.overwrite,false,true,0);
	}
	// mousepad_statusbar_overwrite_clicked: only respond on the left button
	private overwriteClicked(event:PointerEvent):boolean{
		if(event.button!==0)return false;
		// swap the overwrite mode
		this.overwriteEnabled=!this.overwriteEnabled;
		// send the signal
		this.emit('enable-overwrite',this.overwriteEnabled);
		return true;
	}
	// mousepad_statusbar_filetype_clicked: the window's languages menu pops
	// up when it has items; the caller gives it, or nothing when there is none
	private filetypeClicked(event:PointerEvent):boolean{
		if(event.button!==0)return false;
		this.emit('filetype-clicked',event);
		return true;
	}
	// mousepad_statusbar_set_cursor_position
	setCursorPosition(line:number,column:number,selection:number):void{
		this.position.setText(selection>0?'Line: '+line+' Column: '+column+' Selection: '+selection:'Line: '+line+' Column: '+column);
	}
	// mousepad_statusbar_set_encoding with the charset of the encoding; the
	// caller resolves MOUSEPAD_ENCODING_NONE to the default encoding
	setEncoding(charset:string):void{this.encoding.setText(charset);}
	// mousepad_statusbar_set_language, with the language name or null
	setLanguage(name:string|null):void{
		this.language.setText(name===null?'Filetype: None':'Filetype: '+name);
	}
	// mousepad_statusbar_set_overwrite
	setOverwrite(overwrite:boolean):void{
		this.overwrite.setSensitive(overwrite);
		this.overwriteEnabled=overwrite;
	}
}
