// Mousepad 0.7.0 e9b6bebf, mousepad/mousepad-encoding-dialog.c (the
// widgets), mousepad_dialogs_confirm_encoding and mousepad_dialogs_show_error
// (mousepad-dialogs.c) and the header of mousepad_util_dialog_create_header
// and _update_header (mousepad-util.c), on vgtk widgets.
// SPDX-License-Identifier: GPL-2.0-or-later
// File reads and conversions are the worker's (mousepad-encoding-dialog.ts):
// a toggle sends the encoding to read, the worker answers with the preview
// text and the result mousepad_encoding_dialog_read_file shows.
import {GtkDialog,GtkMessageDialog} from '../../vgtk/widgets/window';
import {GtkBin} from '../../vgtk/widgets/container';
import {GtkBox} from '../../vgtk/widgets/box';
import {GtkLabel} from '../../vgtk/widgets/label';
import {GtkImage} from '../../vgtk/widgets/image';
import {GtkButton} from '../../vgtk/widgets/button';
import {GtkSeparator} from '../../vgtk/widgets/separator';
import {GtkRadioButton} from '../../vgtk/widgets/radioButton';
import {GtkComboBox} from '../../vgtk/widgets/comboBox';
import {GtkListStore} from '../../vgtk/widgets/treeStore';
import {GtkProgressBar} from '../../vgtk/widgets/progressBar';
import {GtkScrolledWindow} from '../../vgtk/widgets/scrolledWindow';
import {GtkTextView} from '../../vgtk/widgets/textView';
import type {ProgramMessage} from '../../vgtk/shell';
import {GtkSourceBuffer} from './gtksourceview/gtksourcebuffer';
import type {EncodingDialogTested} from './mousepad-encoding-dialog';

// mousepad-dialogs.h
const MOUSEPAD_RESPONSE_CANCEL=0;
const MOUSEPAD_RESPONSE_OK=8;
const MOUSEPAD_LABEL_CANCEL='_Cancel';
const MOUSEPAD_LABEL_OK='_OK';

const COLUMN_LABEL=0,COLUMN_ID=1;

// the dialog's mount: mousepad.view.ts showDialog and closeDialog
export interface EncodingDialogHost {
	send(type:string,payload?:unknown):void;
	show(dialog:GtkDialog):void;
	close(dialog:GtkDialog):void;
}

// mousepad_util_dialog_create_header: a header above the dialog's own vbox
// (content and action area), returned for _update_header
function createHeader(dialog:GtkDialog,title:string|null,subtitle:string|null,iconName:string|null):{icon:GtkImage;label:GtkLabel}{
	// remove the main vbox; vgtk's GtkDialog.add packs into the content
	// area, gtk_container_add on the dialog is GtkBin's
	const dialogVbox=dialog.getChild()!;
	dialog.remove(dialogVbox);

	// add a new vbox to the main window
	const vbox=new GtkBox({orientation:'vertical',spacing:0,visible:true});
	GtkBin.prototype.add.call(dialog,vbox);

	// create a hbox
	const hbox=new GtkBox({orientation:'horizontal',spacing:12,'border-width':6,visible:true});
	vbox.add(hbox);

	// title icon
	const icon=new GtkImage({'icon-name':iconName??'','icon-size':6,visible:true});
	hbox.packStart(icon,false,false,0);

	// title label
	const label=new GtkLabel({label:headerMarkup(title,subtitle),'use-markup':true,xalign:0,yalign:0.5,visible:true});
	hbox.packStart(label,true,true,0);

	// add the separator between header and content
	vbox.packStart(new GtkSeparator({orientation:'horizontal',visible:true}),false,false,0);

	// add the main dialog box to the new vbox
	vbox.packStart(dialogVbox,true,true,0);
	return {icon,label};
}

// "<b><big>%s</big></b>", then "\n" and the subtitle; a NULL title prints as (null)
function headerMarkup(title:string|null,subtitle:string|null):string{
	const formated='<b><big>'+(title??'(null)')+'</big></b>';
	return subtitle?formated+'\n'+subtitle:formated;
}

// struct _MousepadEncodingDialog
// the WM title of a toplevel the program leaves untitled (g_get_application_name)
const MOUSEPAD_UNTITLED='Mousepad';
class MousepadEncodingDialog extends GtkDialog {
	readonly buttonOk:GtkButton;
	readonly buttonCancel:GtkButton;
	readonly errorBox:GtkBox;
	readonly errorLabel:GtkLabel;
	readonly progressBar:GtkProgressBar;
	readonly radioDefault:GtkRadioButton;
	readonly radioSystem:GtkRadioButton|null;
	readonly radioHistory:GtkRadioButton;
	readonly radioOther:GtkRadioButton;
	readonly store=new GtkListStore(['gchararray','gint']);
	readonly fallbackStore=new GtkListStore(['gchararray','gint']);
	readonly combo:GtkComboBox;
	readonly buffer=new GtkSourceBuffer();
	readonly textview:GtkTextView;
	readonly header:{icon:GtkImage;label:GtkLabel};
	// mousepad_object_set_data (radio, "encoding")
	readonly encodings=new Map<GtkRadioButton,number>();
	// the read the view waits for: OK stays insensitive meanwhile, as no
	// event reaches the synchronous C dialog during mousepad_file_open
	readSerial=0;
	// dialog->title, set by mousepad_encoding_dialog
	dialogTitle='';

	// mousepad_encoding_dialog_init
	constructor(readonly request:number,systemRadio:boolean,private readonly read:(encoding:number)=>void){
		// set some dialog properties
		// upstream sets no title; the wasm program's untitled toplevel shows
		// g_get_application_name ("Mousepad") in the WM, as the differential records
		super({modal:true,visible:true,title:MOUSEPAD_UNTITLED,'default-width':500,'default-height':340});
		Object.assign(this.getActionArea().element.style,{padding:'6px 10px 10px 10px',boxSizing:'border-box'});

		// add buttons
		this.addButton(MOUSEPAD_LABEL_CANCEL,MOUSEPAD_RESPONSE_CANCEL);
		this.buttonOk=this.addButton(MOUSEPAD_LABEL_OK,MOUSEPAD_RESPONSE_OK);

		// create an empty header
		this.header=createHeader(this,null,null,null);

		// dialog vbox
		const area=this.getContentArea();
		const vbox=new GtkBox({orientation:'vertical',spacing:6,visible:true});
		area.packStart(vbox,true,true,0);

		const hbox=new GtkBox({orientation:'horizontal',spacing:6,visible:true});
		vbox.packStart(hbox,false,false,0);

		// encoding radio buttons

		// default encoding
		this.radioDefault=new GtkRadioButton({label:''});
		this.radioDefault.connect('toggled',()=>this.buttonToggled(this.radioDefault));
		hbox.packStart(this.radioDefault,false,false,0);

		// system charset: added only if different from default
		if(systemRadio){
			const radio=new GtkRadioButton({label:'',group:this.radioDefault});
			radio.connect('toggled',()=>this.buttonToggled(radio));
			hbox.packStart(radio,false,false,0);
			this.radioSystem=radio;
		}else this.radioSystem=null;

		// history charset: shown only if different from default and system
		this.radioHistory=new GtkRadioButton({label:'',group:this.radioDefault,'no-show-all':true});
		this.radioHistory.connect('toggled',()=>this.buttonToggled(this.radioHistory));
		hbox.packStart(this.radioHistory,false,false,0);

		// valid conversions to UTF-8 if there are any, else partially valid conversions, else hidden
		this.radioOther=new GtkRadioButton({label:'Other:',group:this.radioDefault,'no-show-all':true});
		this.radioOther.connect('toggled',()=>this.buttonToggled(this.radioOther));
		hbox.packStart(this.radioOther,false,false,0);

		// combobox with other charsets, text renderer for 1st column
		this.combo=new GtkComboBox({model:this.store,'text-column':COLUMN_LABEL,'no-show-all':true});
		Object.assign(this.combo.element.style,{minWidth:'0',maxWidth:'100%'});
		hbox.packStart(this.combo,false,false,0);
		this.combo.connect('changed',()=>this.comboChanged());

		// progress bar
		this.progressBar=new GtkProgressBar({text:'Checking encodings...','show-text':true,'no-show-all':true,visible:true});
		hbox.packStart(this.progressBar,true,true,0);

		// cancel button: mousepad_encoding_dialog_cancel_encoding_test
		this.buttonCancel=new GtkButton({label:MOUSEPAD_LABEL_CANCEL,'use-underline':true,'no-show-all':true,visible:true});
		hbox.packStart(this.buttonCancel,false,false,0);

		// error box
		this.errorBox=new GtkBox({orientation:'horizontal',spacing:6,'no-show-all':true});
		vbox.packStart(this.errorBox,false,false,0);

		// error icon
		this.errorBox.packStart(new GtkImage({'icon-name':'dialog-error','icon-size':4,visible:true}),false,false,0);

		// error label
		this.errorLabel=new GtkLabel({label:'','use-markup':true,visible:true});
		this.errorBox.packStart(this.errorLabel,false,false,0);

		// create text view: not editable, no cursor, no line numbers, no wrap
		const document=new GtkScrolledWindow({visible:true,'shadow-type':'etched-in','hscrollbar-policy':'automatic','vscrollbar-policy':'automatic'});
		Object.assign(document.element.style,{display:'flex',flexDirection:'column'});
		this.textview=new GtkTextView({buffer:this.buffer,visible:true,monospace:true,editable:false,'cursor-visible':false,'wrap-mode':'none','left-margin':2,'right-margin':2});
		Object.assign(this.textview.element.style,{flex:'1 1 auto',minHeight:'0',minWidth:'0'});
		document.add(this.textview);
		vbox.packStart(document,true,true,0);
	}

	// mousepad_encoding_dialog_button_toggled
	buttonToggled(button:GtkRadioButton):void{
		// ignore inactive buttons
		if(!button.getActive())return;
		if(button===this.radioOther){
			this.combo.setSensitive(true);
			this.comboChanged();
		}else{
			this.combo.setSensitive(false);
			this.readFile(this.encodings.get(button)??0);
		}
	}

	// mousepad_encoding_dialog_combo_changed
	comboChanged():void{
		// get the selected item
		const iter=this.combo.getActiveIter();
		if(this.combo.getProperty('sensitive')&&iter){
			// open the file with other encoding
			this.readFile(Number(this.combo.getModel()!.get(iter,COLUMN_ID)));
		}
	}

	// mousepad_encoding_dialog_read_file, up to the worker's mousepad_file_open
	private readFile(encoding:number):void{
		this.readSerial++;
		this.buttonOk.setSensitive(false);
		this.read(encoding);
	}

	// the rest of mousepad_encoding_dialog_read_file
	preview(text:string,ok:boolean,error:string|null):void{
		this.buffer.beginNotUndoableAction();
		try{this.buffer.setText(text);}finally{this.buffer.endNotUndoableAction();}

		// set sensitivity of the ok button
		this.buttonOk.setSensitive(ok);

		// no error, hide the box
		if(ok)this.errorBox.hide();
		else{
			// set the error label, show the error box
			this.errorLabel.setMarkup(error??'');
			this.errorBox.show();
		}
	}

	// the end of mousepad_encoding_dialog_test_encodings_idle
	tested(t:EncodingDialogTested):void{
		this.radioDefault.setLabel(t.defaultLabel);
		this.encodings.set(this.radioDefault,t.defaultEncoding);
		if(this.radioSystem&&t.systemLabel!==undefined){this.radioSystem.setLabel(t.systemLabel);this.encodings.set(this.radioSystem,t.systemEncoding!);}
		if(t.historyLabel!==undefined){this.radioHistory.setLabel(t.historyLabel);this.encodings.set(this.radioHistory,t.historyEncoding!);}
		for(const [label,id] of t.rows)(t.otherLabel?this.fallbackStore:this.store).append([label,id]);

		// hide progress bar and cancel button
		this.progressBar.hide();
		this.buttonCancel.hide();

		if(t.otherLabel){
			this.combo.setModel(this.fallbackStore);
			this.radioOther.setLabel(t.otherLabel);
		}

		const title=this.dialogTitle;
		if(t.choose){
			// update the dialog header
			this.updateHeader(title,t.subtitle);

			// show the default, system and history radio buttons
			this.radioDefault.show();
			if(this.radioSystem)this.radioSystem.show();
			if(t.show.history)this.radioHistory.show();

			// show the "Other" radio button and combo box
			this.radioOther.show();
			this.combo.show();

			// select the first item in the combo box
			this.combo.setActive(0);

			// activate history encoding if possible, or the first valid encoding
			if(t.activate==='history')this.radioHistory.setActive(true);
			else if(t.activate==='default-toggled')this.radioDefault.emit('toggled');
			else if(t.activate==='system')this.radioSystem?.setActive(true);
			else this.radioOther.setActive(true);
		}else{
			// update the dialog header
			this.updateHeader(title,t.subtitle);

			if(t.show.system){this.radioDefault.show();this.radioSystem?.show();}
			if(t.show.history){this.radioDefault.show();this.radioHistory.show();}

			// activate the radio button (maybe hidden)
			this.radioDefault.emit('toggled');
		}
	}

	// mousepad_util_dialog_update_header with the text-x-generic icon
	updateHeader(title:string,subtitle:string|null):void{
		this.header.icon.setProperty('icon-name','text-x-generic');
		this.header.label.setMarkup(headerMarkup(title,subtitle));
	}
}

// the encoding dialog and the encoding questions of one Mousepad window
export class MousepadEncodingDialogView{
	private dialog:MousepadEncodingDialog|undefined;
	constructor(private readonly host:EncodingDialogHost){}

	// true when message was one of this view's
	receive(message:ProgramMessage):boolean{
		const p=(message.payload??{}) as Record<string,unknown>;
		switch(message.type){
			case 'encoding-dialog':{
				const request=Number(p.request);
				const d=new MousepadEncodingDialog(request,!!p.system,encoding=>this.host.send('encoding-dialog-read',{request,serial:d.readSerial,encoding}));
				d.dialogTitle=String(p.title);
				// mousepad_encoding_dialog: the header with the title, before testing
				d.updateHeader(String(p.title),null);
				d.buttonCancel.connect('clicked',()=>this.host.send('encoding-dialog-cancel-test',{request}));
				let answered=false;
				d.connect('response',(_d:unknown,id:number)=>{
					if(answered)return;answered=true;
					this.host.send('encoding-dialog-response',{request,response:id});
				});
				// destroyed under gtk_dialog_run (by its window): GTK_RESPONSE_NONE
				d.connect('destroy',()=>{
					if(this.dialog===d)this.dialog=undefined;
					if(answered)return;answered=true;
					this.host.send('encoding-dialog-response',{request,response:-1});
				});
				this.dialog=d;
				this.host.show(d);
				d.present();
				return true;
			}
			case 'encoding-dialog-progress':{
				const d=this.current(p.request);
				d?.progressBar.setFraction(Number(p.fraction));
				return true;
			}
			case 'encoding-dialog-tested':{
				const d=this.current(p.request);
				d?.tested(p as unknown as EncodingDialogTested);
				return true;
			}
			case 'encoding-dialog-preview':{
				// a stale read is followed by the one the user is waiting for
				const d=this.current(p.request);
				if(d&&p.serial===d.readSerial)d.preview(String(p.text),!!p.ok,p.error==null?null:String(p.error));
				return true;
			}
			case 'encoding-dialog-close':{
				const d=this.current(p.request);
				if(d){this.dialog=undefined;this.host.close(d);}
				return true;
			}
			// mousepad_dialogs_confirm_encoding
			case 'encoding-confirm':{
				const request=Number(p.request);
				const d=new GtkMessageDialog({modal:true,title:MOUSEPAD_UNTITLED,'message-type':'question',buttons:'yes-no',
					text:'The file seems to be encoded in '+String(p.charset)+', but you have chosen '+String(p.userCharset)+' encoding. Do you confirm this choice?',
					'secondary-text':'If not, the guessed encoding will be used.',visible:true});
				this.question(d,request);
				return true;
			}
			// mousepad_dialogs_show_error: no buttons, the window's close answers
			case 'encoding-error':{
				const request=Number(p.request);
				const d=new GtkMessageDialog({modal:true,title:MOUSEPAD_UNTITLED,'message-type':'error',buttons:'none',text:String(p.text),
					'secondary-text':p.secondary==null?'':String(p.secondary),visible:true});
				this.question(d,request);
				return true;
			}
		}
		return false;
	}

	private current(request:unknown):MousepadEncodingDialog|undefined{
		return this.dialog&&this.dialog.request===request?this.dialog:undefined;
	}

	private question(d:GtkDialog,request:number):void{
		let answered=false;
		d.connect('response',(_d:unknown,id:number)=>{
			if(answered)return;answered=true;
			this.host.close(d);
			this.host.send('encoding-dialog-response',{request,response:id});
		});
		// destroyed under gtk_dialog_run (by its window): GTK_RESPONSE_NONE
		d.connect('destroy',()=>{
			if(answered)return;answered=true;
			this.host.send('encoding-dialog-response',{request,response:-1});
		});
		this.host.show(d);
		d.present();
	}
}
