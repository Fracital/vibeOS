// Mousepad 0.7.0 mousepad-dialogs.c: save-as filename, folder and encoding.
// The shared GtkFileChooserDialog on this base only supports Open and Select
// Folder. Compose its save-mode controls locally from vgtk widgets.
import {GtkDialog} from '../../vgtk/widgets/window';
import {GtkBox} from '../../vgtk/widgets/box';
import {GtkLabel} from '../../vgtk/widgets/label';
import {GtkEntry} from '../../vgtk/widgets/entry';
import {GtkButton} from '../../vgtk/widgets/button';
import {GtkComboBoxText} from '../../vgtk/widgets/misc';
import {GtkScrolledWindow} from '../../vgtk/widgets/scrolledWindow';
import {guestPath,type GuestFileEntry} from '../../vgtk/platform/choosers';
import {MOUSEPAD_N_ENCODINGS,mousepad_encoding_get_charset} from './mousepad-encoding';

export interface SaveDialogRequest {request:number;id:number;basename:string;path:string|null;folder:string;encoding:number}
export interface SaveDialogAnswer {choice:'save'|'cancel';path?:string;encoding?:number}
export class MousepadSaveDialog extends GtkDialog{
	private readonly name:GtkEntry;
	private readonly folderLabel:GtkLabel;
	private readonly listing:GtkBox;
	private readonly status:GtkLabel;
	private readonly encoding:GtkComboBoxText;
	private readonly accept:GtkButton;
	private folder:string;
	private generation=0;
	private ready=false;
	constructor(readonly request:SaveDialogRequest,private readonly directory:(path:string,generation:number)=>void,answer:(answer:SaveDialogAnswer)=>void){
		super({title:'Save As',modal:true,visible:true,'default-width':500,'default-height':380});
		this.getActionArea().element.style.paddingTop='4px';
		this.folder=guestPath(request.folder);
		const content=this.getContentArea();
		content.setProperty('spacing',6);content.setBorderWidth(8);
		const filename=new GtkBox({orientation:'horizontal',spacing:6,visible:true});
		filename.element.style.minWidth='0';
		const label=new GtkLabel({label:'_Name:','use-underline':true,visible:true});
		this.name=new GtkEntry({visible:true,text:request.path?request.basename:''});
		Object.assign(this.name.element.style,{minWidth:'0',maxWidth:'100%'});
		Object.assign(this.name.input.style,{minWidth:'0',width:'100%'});
		this.name.input.setAttribute('aria-label','Name');
		label.setMnemonicWidget(this.name);filename.packStart(label,false,false);filename.packStart(this.name,true,true);content.packStart(filename,false,true);
		const pathRow=new GtkBox({orientation:'horizontal',spacing:6,visible:true});
		pathRow.element.style.minWidth='0';
		const up=new GtkButton({label:'Up',visible:true});up.connect('clicked',()=>this.requestFolder(this.folder+'/..'));
		this.folderLabel=new GtkLabel({label:this.folder,xalign:0,ellipsize:'middle',visible:true});
		Object.assign(this.folderLabel.element.style,{minWidth:'0',maxWidth:'100%'});
		pathRow.packStart(up,false,false);pathRow.packStart(this.folderLabel,true,true);
		content.packStart(pathRow,false,true);
		this.listing=new GtkBox({orientation:'vertical',visible:true});
		const scroll=new GtkScrolledWindow({visible:true,'hscrollbar-policy':'automatic','vscrollbar-policy':'automatic'});
		Object.assign(scroll.element.style,{height:'200px',minHeight:'80px'});
		scroll.add(this.listing);content.packStart(scroll,true,true);
		this.status=new GtkLabel({label:'',xalign:0,visible:true,wrap:true});content.packStart(this.status,false,true);
		const encRow=new GtkBox({orientation:'horizontal',spacing:6,visible:true});
		encRow.element.style.minWidth='0';
		encRow.packStart(new GtkLabel({label:'Character Encoding:',visible:true}),false,false);
		this.encoding=new GtkComboBoxText({visible:true});
		Object.assign(this.encoding.element.style,{minWidth:'0',maxWidth:'100%'});
		for(let i=1;i<MOUSEPAD_N_ENCODINGS;i++)this.encoding.append(String(i),mousepad_encoding_get_charset(i)!);
		this.encoding.setProperty('active-id',String(request.encoding));encRow.packStart(this.encoding,true,true);content.packStart(encRow,false,true);
		this.addButton('_Cancel',-6);this.accept=this.addButton('_Save',-3);this.setDefaultResponse(-3);
		this.name.connect('changed',()=>this.updateAccept());
		this.encoding.connect('changed',()=>this.updateAccept());
		let answered=false;
		this.connect('response',(_d,id:number)=>{
			if(answered)return;
			if(id===-3&&!this.accept.getProperty('sensitive'))return;
			answered=true;
			answer(id===-3?{choice:'save',path:guestPath(this.folder+'/'+this.name.getText()),encoding:Number(this.encoding.getProperty('active-id'))}:{choice:'cancel'});
		});
		this.updateAccept();
	}
	private updateAccept(){
		const name=this.name.getText();
		this.accept.setSensitive(this.ready&&name.length>0&&!name.includes('/')&&!name.includes('\0')&&name!=='.'&&name!=='..'&&Number(this.encoding.getProperty('active-id'))>0);
	}
	requestFolder(path:string){
		this.folder=guestPath(path);this.folderLabel.setText(this.folder);this.ready=false;this.status.setText('');
		this.listing.getChildren().forEach(child=>child.destroy());this.updateAccept();
		this.directory(this.folder,++this.generation);
	}
	start(){this.requestFolder(this.folder);this.name.grabFocus();this.name.input.select();}
	setDirectory(path:string,generation:number,entries:readonly GuestFileEntry[],error?:string){
		if(path!==this.folder||generation!==this.generation)return;
		this.listing.getChildren().forEach(child=>child.destroy());
		this.ready=!error;this.status.setText(error??'');
		for(const entry of entries){
			if(!entry.name||entry.name.includes('/')||entry.name==='.'||entry.name==='..'||guestPath(this.folder+'/'+entry.name)!==entry.path)continue;
			const row=new GtkButton({label:entry.name,visible:true});
			row.connect('clicked',()=>{if(entry.directory)this.requestFolder(entry.path);else this.name.setText(entry.name);});
			this.listing.packStart(row,false,true);
		}
		this.updateAccept();
	}
}
