// Thunar 4.21.7 c5787ce8, thunar/thunar-properties-dialog.c (widgets):
// thunar_properties_dialog_class_init key bindings, _constructed, _response
// and the widget side of _update, with the widgets of thunar-size-label.c,
// thunar-emblem-chooser.c and thunar-chooser-button.c, the Question dialog
// of thunar_permissions_chooser_ask_recursive and libxfce4ui's
// XfceFilenameInput. GPL-2.0-or-later; see THUNAR.LICENSE.
// The worker (thunar-properties-dialog.ts) owns the files and sends the
// widget state; this module builds the GtkDialog on vgtk and reports what the
// user does. vgtk has no GtkSpinner, GtkEventBox or GtkFlowBox, and its
// GtkComboBox renders only a text column: see the substitutes below.
import { GtkDialog } from '../../vgtk/widgets/window';
import { GtkBox } from '../../vgtk/widgets/box';
import { GtkButton } from '../../vgtk/widgets/button';
import { GtkCheckButton } from '../../vgtk/widgets/checkButton';
import { GtkComboBox } from '../../vgtk/widgets/comboBox';
import { GtkEntry } from '../../vgtk/widgets/entry';
import { GtkGrid } from '../../vgtk/widgets/grid';
import { GtkImage } from '../../vgtk/widgets/image';
import { GtkLabel } from '../../vgtk/widgets/label';
import { GtkNotebook, GtkFrame } from '../../vgtk/widgets/misc';
import { GtkInfoBar } from '../../vgtk/widgets/extra';
import { GtkProgressBar } from '../../vgtk/widgets/progressBar';
import { GtkScrolledWindow, GtkViewport } from '../../vgtk/widgets/scrolledWindow';
import { GtkSeparator } from '../../vgtk/widgets/separator';
import { GtkColorChooserWidget, gdkRgbaParse, gdkRgbaToString } from '../../vgtk/widgets/colorChooser';
import {
	GVFS_META_EMBLEMS,
	GVFS_META_HIGHLIGHT_BG,
	GVFS_META_HIGHLIGHT_FG,
	gvfsMetadata,
} from '../../gvfs/metadata';
import { GtkListStore } from '../../vgtk/widgets/treeStore';
import type { GtkWidget } from '../../vgtk/widgets/widget';
import type { CloneValue, ProgramMessage, ViewContext } from '../../vgtk/shell';
import { xfceMessageDialogNew, runXfceMessageDialog } from '../libxfce4ui/xfce-dialogs.view';
import { checkFilename } from '../xfdesktop/filename-input';
import { showAppMessageDialog } from './thunar-dialogs.view';
import { labelSetA11yRelation } from './thunar-gtk-extensions.view';
import { ThunarPermissionsChooserView, attrListBold, markupEscape } from './thunar-permissions-chooser.view';
import type { LabelState, PropertiesAsk, PropertiesState, SizeLabelState, SizeLabelType } from './thunar-properties-dialog';

const GTK_RESPONSE_DELETE_EVENT=-4,GTK_RESPONSE_CANCEL=-6,GTK_RESPONSE_CLOSE=-7,GTK_RESPONSE_YES=-8,GTK_RESPONSE_NO=-9,GTK_RESPONSE_HELP=-11;
// NOTEBOOK_PAGE_HIGHLIGHT
const NOTEBOOK_PAGE_HIGHLIGHT=2;
// GtkFlowBox is missing from vgtk: the emblems sit in a homogeneous grid with
// as many columns as a 400px dialog fits (32px image, check indicator, 12px gaps)
const EMBLEM_COLUMNS=5;

// a bold, right-aligned row label of the General grid
function rowLabel(text:string,mnemonic=false):GtkLabel{
	const label=new GtkLabel({label:text,xalign:1,'use-underline':mnemonic,visible:true});
	label.setAttributes(attrListBold());
	return label;
}

// ThunarSizeLabel: the spinner (a "process-working-symbolic" image, since
// vgtk has no GtkSpinner) in place of the event box, and the label
class SizeLabelView {
	readonly root=new GtkBox({orientation:'horizontal',spacing:6,hexpand:true,visible:true});
	private readonly spinner:GtkImage;
	private readonly label=new GtkLabel({label:'Calculating...',xalign:0,selectable:true,wrap:true,visible:true});
	constructor(spinnerUrl:string,cancel:()=>void){
		this.spinner=new GtkImage({src:spinnerUrl,'icon-name':'process-working-symbolic','pixel-size':16,'tooltip-text':'Click here to stop calculating the total size of the folder.','no-show-all':true,visible:false});
		// thunar_size_label_button_press_event: the left button cancels
		this.spinner.connect('button-press-event',(_sender,event:PointerEvent)=>{if(event.button!==0)return false;cancel();return true});
		this.root.element.style.minWidth='0';
		this.root.element.style.maxWidth='100%';
		this.label.element.style.minWidth='0';
		this.label.element.style.maxWidth='100%';
		this.root.packStart(this.spinner,false,false,0);
		this.root.packStart(this.label,true,true,0);
	}
	apply(state:SizeLabelState):void{
		this.spinner.setVisible(state.spinner);
		this.label.setText(state.text);
		this.label.setProperty('tooltip-text',state.tooltip??'');
	}
}

export type PropertiesViewEvent={type:string;[key:string]:CloneValue};

// ThunarPropertiesDialog
export class ThunarPropertiesDialogView {
	readonly dialog:GtkDialog;
	private readonly notebook:GtkNotebook;
	private readonly singleBox:GtkBox;
	private readonly namesBox:GtkBox;
	private readonly iconImage:GtkImage;
	private readonly nameEntry:GtkEntry;
	private readonly namesLabel:GtkLabel;
	private readonly kindLabel:GtkLabel;
	private readonly openwithChooser:GtkComboBox;
	private readonly openwithLabel:GtkLabel;
	private readonly linkEntry:GtkEntry;
	private readonly linkLabel:GtkLabel;
	private readonly originEntry:GtkEntry;
	private readonly originLabel:GtkLabel;
	private readonly locationEntry:GtkEntry;
	private readonly locationLabel:GtkLabel;
	private readonly volumeRow:GtkWidget[];
	private readonly volumeImage:GtkImage;
	private readonly volumeLabel:GtkLabel;
	private readonly dates:Record<'created'|'modified'|'accessed'|'deleted',[GtkLabel,GtkLabel]>;
	private readonly accessedSpacer:GtkBox;
	private readonly sizes:Record<SizeLabelType,SizeLabelView>;
	private readonly contentLabel:GtkLabel;
	private readonly fsDataSeparator:GtkSeparator;
	private readonly filesystem:[GtkLabel,GtkBox,GtkLabel];
	private readonly capacity:[GtkLabel,GtkBox,GtkLabel];
	private readonly freespace:[GtkLabel,GtkBox,GtkLabel];
	private readonly freespaceBar:GtkProgressBar;
	private readonly emblemTable:GtkGrid;
	private emblemButtons=new Map<string,GtkCheckButton>();
	private emblemKey='';
	private openWithKey='';
	private readonly permissions:ThunarPermissionsChooserView;
	private readonly colorChooser?:GtkColorChooserWidget;
	private readonly editorButton?:GtkBox;
	private readonly highlightButtons?:GtkBox;
	private readonly highlightPreview?:GtkLabel;
	private readonly highlightApplyButton?:GtkButton;
	private pendingBg:string|null=null;
	private pendingFg:string|null=null;
	private highlightLoadedKey='';
	private state?:PropertiesState;
	private applying=false;
	private whitespaceTimer?:ReturnType<typeof setTimeout>;
	constructor(state:PropertiesState,emit:(event:PropertiesViewEvent)=>void){
		const icon=(name:string)=>state.iconUrls[name]??'';
		this.dialog=new GtkDialog({title:state.title,'default-width':400,'default-height':430});
		this.dialog.addButton('_Help',GTK_RESPONSE_HELP);
		this.dialog.addButton('_Close',GTK_RESPONSE_CLOSE);
		Object.assign(this.dialog.getActionArea().element.style,{padding:'6px 10px 10px 10px',boxSizing:'border-box'});
		this.notebook=new GtkNotebook({'border-width':6,visible:true});
		Object.assign(this.notebook.element.style,{minWidth:'0',minHeight:'0'});
		this.dialog.getContentArea().packStart(this.notebook,true,true,0);
		const grid=new GtkGrid({'column-spacing':12,'row-spacing':6,'border-width':12,visible:true});
		Object.assign(grid.element.style,{gridTemplateColumns:'auto minmax(0, 1fr)',width:'100%',minWidth:'0',maxWidth:'100%',boxSizing:'border-box',overflowY:'auto'});
		this.notebook.appendPage(grid,new GtkLabel({label:'General',visible:true}));
		let row=0;

		const fitControl=(widget:GtkWidget)=>{
			Object.assign(widget.element.style,{minWidth:'0',maxWidth:'100%',width:'100%',boxSizing:'border-box'});
		};
		const fitEntry=(entry:GtkEntry)=>{
			fitControl(entry);
			Object.assign(entry.input.style,{minWidth:'0',width:'100%'});
		};

		// First box (icon, name) for 1 file
		this.singleBox=new GtkBox({orientation:'horizontal',spacing:6,'no-show-all':true});
		grid.attach(this.singleBox,0,row,1,1);
		// In upstream Thunar, the icon button uses GTK_RELIEF_NONE for regular files/disks (no box background or border).
		const iconButton=new GtkButton({visible:true,relief:'none'});
		Object.assign(iconButton.element.style,{padding:'2px',minWidth:'0',minHeight:'0'});
		this.singleBox.packStart(iconButton,false,true,0);
		this.iconImage=new GtkImage({'pixel-size':48,visible:true});
		this.iconImage.setSizeRequest(48,48);
		iconButton.add(this.iconImage);
		let label=rowLabel('_Name:',true);
		this.singleBox.packEnd(label,true,true,0);
		// XfceFilenameInput with max-text-length 255 (thunar_g_file_get_fs_max_name_length (NULL))
		this.nameEntry=new GtkEntry({hexpand:true,valign:'center','no-show-all':true});
		fitEntry(this.nameEntry);
		label.setMnemonicWidget(this.nameEntry);
		this.nameEntry.connect('changed',()=>this.filenameChanged());
		this.nameEntry.connect('activate',()=>emit({type:'name',text:this.nameEntry.getText()}));
		this.nameEntry.connect('focus-out-event',()=>{emit({type:'name',text:this.nameEntry.getText()});return false});
		grid.attach(this.nameEntry,1,row,1,1);
		++row;

		// First box (icon, name) for multiple files
		this.namesBox=new GtkBox({orientation:'horizontal',spacing:6,'no-show-all':true,visible:false});
		grid.attach(this.namesBox,0,row,1,1);
		const image=new GtkImage({src:icon('text-x-generic'),'icon-name':'text-x-generic','pixel-size':48,visible:true});
		image.setSizeRequest(48,48);
		this.namesBox.packStart(image,false,true,0);
		this.namesBox.packEnd(rowLabel('Names:'),true,true,0);
		this.namesLabel=new GtkLabel({label:'',xalign:0,hexpand:true,ellipsize:'end',selectable:true,'no-show-all':true,visible:false});
		Object.assign(this.namesLabel.element.style,{minWidth:'0',maxWidth:'100%'});
		grid.attach(this.namesLabel,1,row,1,1);
		++row;

		// Second box (kind, open with, link target, original path, location, volume)
		grid.attach(rowLabel('Kind:'),0,row,1,1);
		this.kindLabel=new GtkLabel({xalign:0,selectable:true,ellipsize:'end',visible:true});
		Object.assign(this.kindLabel.element.style,{minWidth:'0',maxWidth:'100%'});
		grid.attach(this.kindLabel,1,row,1,1);
		++row;
		this.openwithLabel=rowLabel('_Open With:',true);
		this.openwithLabel.setProperty('no-show-all',true);
		grid.attach(this.openwithLabel,0,row,1,1);
		this.openwithChooser=new GtkComboBox({'text-column':0,hexpand:true,'no-show-all':true,visible:false});
		fitControl(this.openwithChooser);
		this.openwithLabel.setMnemonicWidget(this.openwithChooser);
		// thunar_chooser_button_row_separator
		this.openwithChooser.setRowSeparatorFunc((model,iter)=>model.get(iter,0)==null);
		this.openwithChooser.connect('changed',()=>{if(!this.applying)emit({type:'open-with',index:this.openwithChooser.getActive()})});
		grid.attach(this.openwithChooser,1,row,1,1);
		++row;
		const entryRow=(text:string,expand:boolean):[GtkLabel,GtkEntry]=>{
			const rowName=rowLabel(text);
			rowName.setProperty('no-show-all',true);
			rowName.setVisible(false);
			grid.attach(rowName,0,row,1,1);
			const entry=new GtkEntry({editable:false,'has-frame':false,'no-show-all':true,visible:false,...(expand?{hexpand:true}:{})});
			fitEntry(entry);
			grid.attach(entry,1,row,1,1);
			++row;
			return [rowName,entry];
		};
		[this.linkLabel,this.linkEntry]=entryRow('Link Target:',false);
		[this.originLabel,this.originEntry]=entryRow('Original Path:',true);
		[this.locationLabel,this.locationEntry]=entryRow('Location:',false);
		label=rowLabel('Volume:');
		label.setProperty('no-show-all',true);label.setVisible(false);
		grid.attach(label,0,row,1,1);
		const volumeBox=new GtkBox({orientation:'horizontal',spacing:6,hexpand:true,'no-show-all':true,visible:false});
		Object.assign(volumeBox.element.style,{minWidth:'0',maxWidth:'100%'});
		grid.attach(volumeBox,1,row,1,1);
		this.volumeImage=new GtkImage({'pixel-size':16,'no-show-all':true,visible:false});
		volumeBox.packStart(this.volumeImage,false,true,0);
		this.volumeLabel=new GtkLabel({xalign:0,selectable:true,'no-show-all':true,visible:false});
		Object.assign(this.volumeLabel.element.style,{minWidth:'0',maxWidth:'100%'});
		volumeBox.packStart(this.volumeLabel,true,true,0);
		this.volumeRow=[label,volumeBox,this.volumeImage,this.volumeLabel];
		++row;
		const spacer=()=>new GtkBox({orientation:'vertical','height-request':12});
		let space=spacer();space.show();
		grid.attach(space,0,row,2,1);
		++row;

		// Third box (created, modified, accessed, deleted)
		const dateRow=(text:string):[GtkLabel,GtkLabel]=>{
			const rowName=rowLabel(text);
			rowName.setProperty('no-show-all',true);rowName.setVisible(false);
			grid.attach(rowName,0,row,1,1);
			const value=new GtkLabel({xalign:0,selectable:true,hexpand:true,'no-show-all':true,visible:false});
			Object.assign(value.element.style,{minWidth:'0',maxWidth:'100%'});
			grid.attach(value,1,row,1,1);
			++row;
			return [rowName,value];
		};
		const created=dateRow('Created:'),modified=dateRow('Modified:'),accessed=dateRow('Accessed:'),deleted=dateRow('Deleted:');
		this.dates={created,modified,accessed,deleted};
		this.accessedSpacer=spacer();
		this.accessedSpacer.setProperty('no-show-all',true);
		grid.attach(this.accessedSpacer,0,row,2,1);
		++row;

		// Fourth box (size)
		const sizeRow=(text:string,type:SizeLabelType):[GtkLabel,SizeLabelView]=>{
			const rowName=rowLabel(text);
			grid.attach(rowName,0,row,1,1);
			const view=new SizeLabelView(icon('process-working-symbolic'),()=>emit({type:'size-cancel',label:type}));
			grid.attach(view.root,1,row,1,1);
			++row;
			return [rowName,view];
		};
		const size=sizeRow('Size:','size')[1],sizeOnDisk=sizeRow('Size on Disk:','size-on-disk')[1];
		space=spacer();space.show();
		grid.attach(space,0,row,2,1);
		++row;

		// Fifth box (content, capacity, free space)
		const [contentLabel,content]=sizeRow('Content:','content');
		contentLabel.setProperty('no-show-all',true);
		content.root.setProperty('no-show-all',true);
		this.contentLabel=contentLabel;
		this.sizes={size,'size-on-disk':sizeOnDisk,content};
		// separate filesystem data from file data
		this.fsDataSeparator=new GtkSeparator({orientation:'horizontal',halign:'fill','margin-top':5,'margin-bottom':5,'no-show-all':true,visible:false});
		grid.attach(this.fsDataSeparator,0,row,2,1);
		++row;
		const fsRow=(text:string,tooltip?:string):[GtkLabel,GtkBox,GtkLabel]=>{
			const rowName=rowLabel(text);rowName.setProperty('yalign',0);
			rowName.setProperty('no-show-all',true);rowName.setVisible(false);
			grid.attach(rowName,0,row,1,1);
			const vbox=new GtkBox({orientation:'vertical',spacing:4,hexpand:true,'no-show-all':true,visible:false});
			Object.assign(vbox.element.style,{minWidth:'0',maxWidth:'100%'});
			grid.attach(vbox,1,row,1,1);
			const value=new GtkLabel({xalign:0,selectable:true,wrap:true,visible:true,...(tooltip?{'tooltip-text':tooltip}:{})});
			Object.assign(value.element.style,{minWidth:'0',maxWidth:'100%',overflowWrap:'anywhere'});
			vbox.packStart(value,true,true,0);
			++row;
			return [rowName,vbox,value];
		};
		this.filesystem=fsRow('Filesystem:');
		this.capacity=fsRow('Capacity:','Be aware that a portion of the filesystem\u2019s total capacity is reserved for metadata. Consequently, the usable capacity is less than the total capacity.');
		this.freespace=fsRow('Usage:','If the filesystem\u2019s usable capacity is unknown, its total capacity is assumed to represent 100%.');
		this.freespaceBar=new GtkProgressBar({visible:true});
		this.freespaceBar.setSizeRequest(-1,10);
		Object.assign(this.freespaceBar.element.style,{minWidth:'0',maxWidth:'100%',width:'100%'});
		this.freespace[1].packStart(this.freespaceBar,true,true,0);
		space=spacer();space.show();
		grid.attach(space,0,row,2,1);
		++row;

		// Emblem chooser: a GtkScrolledWindow with a viewport
		const emblems=new GtkScrolledWindow({'hscrollbar-policy':'never','vscrollbar-policy':'automatic',visible:true});
		const viewport=new GtkViewport({'shadow-type':'none',visible:true});
		emblems.add(viewport);
		this.emblemTable=new GtkGrid({'column-homogeneous':true,'row-homogeneous':true,'column-spacing':12,'row-spacing':12,visible:true});
		viewport.add(this.emblemTable);
		this.notebook.appendPage(emblems,new GtkLabel({label:'Emblems',visible:true}));
		this.emitEmblem=(emblem,active)=>emit({type:'emblem',emblem,active});

		// Highlight Color Chooser wired to GVfs metadata
		if(state.highlight){
			const highlight=new GtkGrid({halign:'fill','column-spacing':12,'row-spacing':8,'border-width':12,visible:true});
			Object.assign(highlight.element.style,{gridTemplateColumns:'minmax(0, 1fr)',gridAutoRows:'max-content',alignContent:'start',overflowY:'auto',overflowX:'hidden',minWidth:'0',minHeight:'0',boxSizing:'border-box'});
			this.notebook.appendPage(highlight,new GtkLabel({label:'Highlight',visible:true}));
			let hrow=0;
			this.colorChooser=new GtkColorChooserWidget({vexpand:false,hexpand:true,visible:true});
			Object.assign(this.colorChooser.element.style,{minWidth:'0',maxWidth:'100%',overflow:'hidden'});
			this.colorChooser.connect('notify::show-editor',()=>this.colorEditorChanged());
			this.notebook.connect('switch-page',(_n,_child,page:number)=>{
				// if the highlight tab is not active the color editor is switched off
				if(page!==NOTEBOOK_PAGE_HIGHLIGHT)this.colorChooser?.setProperty('show-editor',false);
			});
			highlight.attach(this.colorChooser,0,hrow,1,1);
			hrow++;
			if(!state.metadataSupported){
				const frame=new GtkFrame({'border-width':0,'shadow-type':'none',visible:true});
				Object.assign(frame.element.style,{minWidth:'0',maxWidth:'100%'});
				highlight.attach(frame,0,hrow,1,1);
				this.colorChooser.setSensitive(false);
				const title=new GtkLabel({label:'Missing dependencies',visible:true});
				title.setAttributes(attrListBold());
				frame.setLabelWidget(title);
				const infobar=new GtkInfoBar({'border-width':8,'message-type':'warning',visible:true});
				Object.assign(infobar.element.style,{minWidth:'0',maxWidth:'100%'});
				const message=new GtkLabel({visible:true,wrap:true,xalign:0});
				message.setMarkup('It looks like <a href="https://wiki.gnome.org/Projects/gvfs">gvfs</a> is not available.\nThis feature will not work. <a href="https://docs.xfce.org/xfce/thunar/unix-filesystem#gnome_virtual_file_system">[Read more]</a>');
				infobar.getContentArea().add(message);
				frame.add(infobar);
				hrow++;
			}else{
				this.highlightPreview=new GtkLabel({label:state.name||'Highlight Preview',xalign:0.5,visible:true});
				Object.assign(this.highlightPreview.element.style,{padding:'6px 10px',borderRadius:'4px',border:'1px solid rgba(128,128,128,0.35)',minWidth:'0',maxWidth:'100%',boxSizing:'border-box'});
				highlight.attach(this.highlightPreview,0,hrow,1,1);
				hrow++;
			}
			this.highlightButtons=new GtkBox({orientation:'horizontal',spacing:6,hexpand:true,vexpand:false,'no-show-all':true,visible:true});
			Object.assign(this.highlightButtons.element.style,{flexWrap:'wrap',gap:'6px',minWidth:'0',maxWidth:'100%'});
			highlight.attach(this.highlightButtons,0,hrow,1,1);
			if(!state.metadataSupported)this.highlightButtons.setSensitive(false);
			const button=(text:string,end:boolean)=>{
				const widget=new GtkButton({label:text,'use-underline':true,vexpand:false,valign:'end',visible:true});
				if(end)this.highlightButtons!.packEnd(widget,false,false,0);else this.highlightButtons!.packStart(widget,false,false,0);
				return widget;
			};
			const apply=button('_Apply',true);
			apply.element.classList.add('suggested-action');
			apply.setSensitive(false);
			this.highlightApplyButton=apply;
			const reset=button('_Reset',true);
			const setFg=button('Set _Foreground',false);
			const setBg=button('Set _Background',false);
			setFg.connect('clicked',()=>{
				if(!this.colorChooser)return;
				this.pendingFg=gdkRgbaToString(this.colorChooser.getRgba());
				this.updateHighlightPreview();
				this.highlightApplyButton?.setSensitive(true);
			});
			setBg.connect('clicked',()=>{
				if(!this.colorChooser)return;
				this.pendingBg=gdkRgbaToString(this.colorChooser.getRgba());
				this.updateHighlightPreview();
				this.highlightApplyButton?.setSensitive(true);
			});
			apply.connect('clicked',()=>{
				const uris=this.state?.fileUris??[];
				for(const uri of uris){
					if(this.pendingBg)gvfsMetadata.setMetadata(uri,GVFS_META_HIGHLIGHT_BG,this.pendingBg);
					else gvfsMetadata.unsetMetadata(uri,GVFS_META_HIGHLIGHT_BG);
					if(this.pendingFg)gvfsMetadata.setMetadata(uri,GVFS_META_HIGHLIGHT_FG,this.pendingFg);
					else gvfsMetadata.unsetMetadata(uri,GVFS_META_HIGHLIGHT_FG);
				}
				this.highlightApplyButton?.setSensitive(false);
			});
			reset.connect('clicked',()=>{
				this.pendingBg=null;
				this.pendingFg=null;
				const uris=this.state?.fileUris??[];
				for(const uri of uris){
					gvfsMetadata.unsetMetadata(uri,GVFS_META_HIGHLIGHT_BG);
					gvfsMetadata.unsetMetadata(uri,GVFS_META_HIGHLIGHT_FG);
				}
				this.updateHighlightPreview();
				this.highlightApplyButton?.setSensitive(false);
			});
			this.editorButton=new GtkBox({orientation:'vertical',spacing:0,'no-show-all':true,visible:false});
			highlight.attach(this.editorButton,0,hrow,1,1);
			const back=new GtkButton({visible:true});
			back.add(new GtkImage({src:icon('go-previous'),'icon-name':'go-previous','pixel-size':16,visible:true}));
			// thunar_properties_dialog_color_editor_close
			back.connect('clicked',()=>{const chooser=this.colorChooser!;chooser.setRgba(chooser.getRgba());chooser.setProperty('show-editor',false)});
			this.editorButton.packStart(back,true,true,0);
		}

		// Permissions chooser
		this.permissions=new ThunarPermissionsChooserView(icon,event=>emit(event as PropertiesViewEvent));
		this.permissions.root.setProperty('no-show-all',true);
		this.notebook.appendPage(this.permissions.root,new GtkLabel({label:'Permissions',visible:true}));

		// thunar_properties_dialog_response; vgtk answers Escape with
		// GTK_RESPONSE_CANCEL where GTK sends the dialog a delete event
		this.dialog.connect('response',(_sender,response:number)=>{
			if(response===GTK_RESPONSE_HELP)emit({type:'help'});
			else if(response===GTK_RESPONSE_CLOSE||response===GTK_RESPONSE_DELETE_EVENT||response===GTK_RESPONSE_CANCEL)this.dialog.destroy();
		});
		this.dialog.connect('delete-event',()=>{this.dialog.destroy();return true});
		// the "reload" binding (F5, Ctrl+R) and the "close" binding of
		// ThunarAbstractDialog (Ctrl+W)
		this.dialog.connect('key-press-event',(_sender,event:KeyboardEvent)=>{
			const key=event.key.toLowerCase();
			if(event.key==='F5'&&!event.ctrlKey&&!event.altKey||event.ctrlKey&&!event.altKey&&key==='r'){emit({type:'reload'});return true}
			if(event.ctrlKey&&!event.altKey&&key==='w'){this.dialog.close();return true}
			return false;
		});
		this.apply(state);
	}
	private readonly emitEmblem:(emblem:string,active:boolean)=>void;

	// xfce_filename_input_entry_changed: the icon, tooltip and style
	private filenameChanged():void{
		clearTimeout(this.whitespaceTimer);this.whitespaceTimer=undefined;
		const entry=this.nameEntry,result=checkFilename(entry.getText(),255);
		entry.setIconFromIconName('secondary',result.icon);
		entry.setProperty('tooltip-text',result.tooltip);
		entry.element.classList.remove('warning');
		entry.element.classList.toggle('error',!result.valid);
		if(result.whitespaceWarning)this.whitespaceTimer=setTimeout(()=>{
			this.whitespaceTimer=undefined;
			entry.setIconFromIconName('secondary','dialog-warning');
			entry.setProperty('tooltip-text','Filenames should not start or end with a space');
			entry.element.classList.add('warning');
		},1000);
	}
	// the name entry part of thunar_properties_dialog_update_single
	private applyName(state:PropertiesState):void{
		this.nameEntry.setProperty('editable',state.nameEditable);
		if(state.name===this.nameEntry.getText())return;
		this.nameEntry.setText(state.name);
		this.focusName(state);
	}
	// grab the input focus and select the pre-dot part of the name
	private focusName(state:PropertiesState):void{
		this.nameEntry.grabFocus();
		if(state.nameSelect>0)this.nameEntry.input.setSelectionRange(0,state.nameSelect);
		else this.nameEntry.input.select();
	}
	// thunar_properties_dialog_rename_error
	resetName(text:string):void{this.nameEntry.setText(text)}
	present():void{
		this.dialog.present();
		if(this.state)this.apply(this.state);
		if(this.state?.singleBox)this.focusName(this.state);
	}

	apply(state:PropertiesState):void{
		this.state=state;
		this.applying=true;
		try{
			this.dialog.setProperty('title',state.title);
			// the single box binds the name entry; the names box is its inverse
			for(const widget of [this.singleBox,this.nameEntry])widget.setVisible(state.singleBox);
			for(const widget of [this.namesBox,this.namesLabel])widget.setVisible(!state.singleBox);
			this.iconImage.setProperty('src',state.iconUrl);
			if(state.singleBox)this.applyName(state);
			this.applyLabel(this.namesLabel,state.names);
			this.kindLabel.setText(state.kind.text);
			if(state.kind.tooltip!==null)this.kindLabel.setProperty('tooltip-text',state.kind.tooltip);
			this.applyOpenWith(state);
			this.linkLabel.setText(state.linkLabel);
			for(const [rowName,entry,value] of [[this.linkLabel,this.linkEntry,state.link],[this.originLabel,this.originEntry,state.origin],[this.locationLabel,this.locationEntry,state.location]] as [GtkLabel,GtkEntry,LabelState][]){
				entry.setText(value.text);
				if(value.tooltip!==null)entry.setProperty('tooltip-text',value.tooltip);
				entry.setVisible(value.visible);rowName.setVisible(value.visible);
			}
			for(const widget of this.volumeRow)widget.setVisible(state.volume.visible);
			this.volumeLabel.setText(state.volume.text);
			this.volumeImage.setProperty('src',state.volume.iconUrl);
			for(const key of ['created','modified','accessed','deleted'] as const){
				const [rowName,value]=this.dates[key];
				value.setText(state[key].text);
				value.setVisible(state[key].visible);rowName.setVisible(state[key].visible);
			}
			this.accessedSpacer.setVisible(state.accessed.visible);
			this.sizes.size.apply(state.size);
			this.sizes['size-on-disk'].apply(state.sizeOnDisk);
			this.sizes.content.apply(state.content);
			this.contentLabel.setVisible(state.contentVisible);this.sizes.content.root.setVisible(state.contentVisible);
			this.fsDataSeparator.setVisible(state.fsSeparator);
			for(const [[rowName,vbox,value],data] of [[this.filesystem,state.filesystem],[this.capacity,state.capacity],[this.freespace,state.freespace]] as [[GtkLabel,GtkBox,GtkLabel],LabelState][]){
				value.setText(data.text);
				vbox.setVisible(data.visible);rowName.setVisible(data.visible);
			}
			this.freespaceBar.setProperty('fraction',state.freespace.fraction);
			// hide the permissions chooser for trashed files
			this.permissions.root.setVisible(state.permissionsVisible);
			this.permissions.apply(state.permissions);
			this.applyEmblems(state);
			this.applyHighlight(state);
		}finally{this.applying=false}
	}
	private applyLabel(label:GtkLabel,state:LabelState):void{
		label.setText(state.text);
		if(state.tooltip!==null)label.setProperty('tooltip-text',state.tooltip);
	}
	// ThunarChooserButton: the store (names only, see the header) and its tooltip
	private applyOpenWith(state:PropertiesState):void{
		const {openWith}=state;
		this.openwithChooser.setVisible(openWith.visible);this.openwithLabel.setVisible(openWith.visible);
		if(openWith.tooltip!==null)this.openwithChooser.setProperty('tooltip-text',openWith.tooltip);
		const key=JSON.stringify(openWith.rows.map(row=>row.name));
		if(key!==this.openWithKey){
			this.openWithKey=key;
			const store=new GtkListStore(['gchararray']);
			for(const item of openWith.rows)store.append([item.name]);
			this.openwithChooser.setModel(store);
		}
		if(this.openwithChooser.getActive()!==openWith.active)this.openwithChooser.setActive(openWith.active);
	}
	// thunar_emblem_chooser_create_buttons and _file_changed; vgtk toggle
	// buttons have no inconsistent state, so it is only kept as a property
	private applyEmblems(state:PropertiesState):void{
		const key=JSON.stringify(state.emblems.map(item=>[item.emblem,item.iconUrl]));
		if(key!==this.emblemKey){
			this.emblemKey=key;
			for(const child of this.emblemTable.getChildren())child.destroy();
			this.emblemButtons=new Map();
			state.emblems.forEach((item,index)=>{
				const button=new GtkCheckButton({'can-focus':false,visible:true});
				const image=new GtkImage({src:item.iconUrl,'pixel-size':32,'tooltip-text':item.tooltip,visible:true});
				button.add(image);
				button.connect('toggled',()=>{
					if(this.applying)return;
					const active=button.getActive();
					const activeEmblems:string[]=[];
					for(const [emblemName,btn] of this.emblemButtons){
						if(btn.getActive())activeEmblems.push(emblemName);
					}
					for(const uri of this.state?.fileUris??[]){
						if(activeEmblems.length)gvfsMetadata.setMetadata(uri,GVFS_META_EMBLEMS,activeEmblems);
						else gvfsMetadata.unsetMetadata(uri,GVFS_META_EMBLEMS);
					}
					this.emitEmblem(item.emblem,active);
				});
				this.emblemTable.attach(button,index%EMBLEM_COLUMNS,Math.floor(index/EMBLEM_COLUMNS),1,1);
				this.emblemButtons.set(item.emblem,button);
			});
		}
		const uris=state.fileUris??[];
		const persistedCounts=new Map<string,number>();
		for(const uri of uris){
			const stored=gvfsMetadata.getMetadata(uri,GVFS_META_EMBLEMS);
			const list=Array.isArray(stored)?stored:typeof stored==='string'&&stored?[stored]:[];
			for(const name of list)persistedCounts.set(name,(persistedCounts.get(name)??0)+1);
		}
		for(const item of state.emblems){
			const button=this.emblemButtons.get(item.emblem);
			if(!button)continue;
			const persistedCount=persistedCounts.get(item.emblem)??0;
			const active=uris.length?persistedCount===uris.length||item.active:item.active;
			const inconsistent=uris.length>1&&persistedCount>0&&persistedCount<uris.length?true:item.inconsistent;
			button.setProperty('inconsistent',inconsistent);
			if(!inconsistent&&button.getActive()!==active)button.setProperty('active',active);
		}
	}
	private applyHighlight(state:PropertiesState):void{
		if(!this.highlightPreview)return;
		this.highlightPreview.setText(state.singleBox?state.name||'Highlight Preview':state.names.text||'Multiple Files');
		const key=(state.fileUris??[]).join('\0');
		if(key!==this.highlightLoadedKey){
			this.highlightLoadedKey=key;
			const firstUri=state.fileUris?.[0];
			const bg=firstUri?gvfsMetadata.getMetadata(firstUri,GVFS_META_HIGHLIGHT_BG):undefined;
			const fg=firstUri?gvfsMetadata.getMetadata(firstUri,GVFS_META_HIGHLIGHT_FG):undefined;
			this.pendingBg=typeof bg==='string'&&bg?bg:null;
			this.pendingFg=typeof fg==='string'&&fg?fg:null;
			const seed=this.pendingBg??this.pendingFg;
			if(seed&&this.colorChooser){
				const parsed=gdkRgbaParse(seed);
				if(parsed)this.colorChooser.setRgba(parsed);
			}
			this.highlightApplyButton?.setSensitive(false);
		}
		this.updateHighlightPreview();
	}
	private updateHighlightPreview():void{
		if(!this.highlightPreview)return;
		this.highlightPreview.element.style.backgroundColor=this.pendingBg??'';
		this.highlightPreview.element.style.color=this.pendingFg??'';
	}
	// thunar_properties_dialog_color_editor_changed (the example box is
	// never built without GVfs metadata)
	private colorEditorChanged():void{
		const show=Boolean(this.colorChooser?.getProperty('show-editor'));
		this.editorButton?.setVisible(show);
		this.highlightButtons?.setVisible(!show);
	}
	dispose():void{clearTimeout(this.whitespaceTimer)}
}

// thunar_permissions_chooser_ask_recursive's dialog
function showRecursiveQuestion(context:ViewContext,iconUrl:string,respond:(response:number,remember:boolean)=>void):()=>void{
	if(!context.mountTransient){respond(GTK_RESPONSE_DELETE_EVENT,false);return()=>{}}
	const dialog=new GtkDialog({title:'Question',modal:true,'destroy-with-parent':true,'default-width':380});
	dialog.addButton('_Cancel',GTK_RESPONSE_CANCEL);dialog.addButton('_No',GTK_RESPONSE_NO);dialog.addButton('_Yes',GTK_RESPONSE_YES);
	dialog.setDefaultResponse(GTK_RESPONSE_YES);
	Object.assign(dialog.getActionArea().element.style,{padding:'6px 10px 10px 10px',boxSizing:'border-box'});
	const hbox=new GtkBox({orientation:'horizontal',spacing:6,'border-width':8,visible:true});
	dialog.getContentArea().packStart(hbox,true,true,0);
	hbox.packStart(new GtkImage({src:iconUrl,'icon-name':'dialog-question','pixel-size':48,halign:'center',valign:'start',visible:true}),false,false,0);
	const vbox=new GtkBox({orientation:'vertical',spacing:6,visible:true});
	hbox.packStart(vbox,true,true,0);
	// thunar_pango_attr_list_big_bold, through markup (no scale attribute in vgtk)
	const title=new GtkLabel({xalign:0,visible:true});
	title.setMarkup('<span size="large" weight="bold">'+markupEscape('Apply recursively?')+'</span>');
	vbox.packStart(title,false,false,0);
	vbox.packStart(new GtkLabel({label:'Do you want to apply your changes recursively to\nall files and subfolders below the selected folder?',xalign:0,visible:true}),true,true,0);
	const check=new GtkCheckButton({label:'Do _not ask me again','use-underline':true,'tooltip-text':'If you select this option your choice will be remembered and you won\'t be asked again. You can use the preferences dialog to alter your choice afterwards.',visible:true});
	vbox.packStart(check,false,false,0);
	labelSetA11yRelation(title,check);
	let finished=false,release:()=>void=()=>{};
	const close=(response:number)=>{if(finished)return;finished=true;const remember=check.getActive();release();dialog.destroy();respond(response,remember)};
	dialog.connect('response',(_sender,id:number)=>close(id));
	try{release=context.mountTransient(dialog);dialog.present()}
	catch(error){close(GTK_RESPONSE_DELETE_EVENT);throw error}
	return()=>close(GTK_RESPONSE_DELETE_EVENT);
}

// The properties dialogs of one Thunar window view
export class ThunarPropertiesDialogsView {
	private readonly context:ViewContext;
	private readonly dialogs=new Map<number,{view:ThunarPropertiesDialogView;release:()=>void;closing:boolean;asks:Set<()=>void>}>();
	constructor(context:ViewContext){this.context=context}
	// handles the "properties-*" messages of the worker
	receive(message:ProgramMessage):boolean{
		if(!message.type.startsWith('properties-'))return false;
		const data=message.payload as {id?:number;state?:PropertiesState;value?:unknown;request?:number;ask?:PropertiesAsk}|undefined;
		const id=data?.id;
		if(typeof id!=='number')return true;
		const entry=this.dialogs.get(id);
		switch(message.type){
			case 'properties-open':{
				if(entry||!data?.state||!this.context.mountTransient)return true;
				const send=(event:PropertiesViewEvent)=>this.context.send('properties-event',{id,...event},true);
				const view=new ThunarPropertiesDialogView(data.state,send);
				const record={view,release:()=>{},closing:false,asks:new Set<()=>void>()};
				this.dialogs.set(id,record);
				// gtk_widget_destroy from the Close button, the window manager or
				// a key binding: the worker drops its files
				view.dialog.connect('destroy',()=>{
					if(this.dialogs.get(id)!==record)return;
					this.dialogs.delete(id);view.dispose();
					for(const cancel of [...record.asks])cancel();
					if(!record.closing)this.context.send('properties-event',{id,type:'closed'});
				});
				try{record.release=this.context.mountTransient(view.dialog);view.present()}
				catch(error){this.dialogs.delete(id);view.dialog.destroy();throw error}
				return true;
			}
			case 'properties-state':if(entry&&data?.value)entry.view.apply(data.value as PropertiesState);return true;
			case 'properties-name-reset':if(entry&&typeof data?.value==='string')entry.view.resetName(data.value);return true;
			case 'properties-destroy':if(entry){entry.closing=true;entry.view.dialog.destroy()}return true;
			case 'properties-ask':{
				const request=data?.request,ask=data?.ask;
				if(typeof request!=='number'||!ask)return true;
				const answer=(response:number,check?:boolean)=>{
					if(this.dialogs.has(id))this.context.send('properties-event',{id,type:'answer',request,response,...(check!==undefined?{check}:{})});
				};
				if(!entry){answer(GTK_RESPONSE_DELETE_EVENT);return true}
				let cancel:()=>void=()=>{};
				const done=()=>{entry.asks.delete(cancel)};
				if(ask.kind==='message'){
					cancel=showAppMessageDialog(this.context,ask.spec,response=>{done();answer(response)});
				}else if(ask.kind==='recursive'){
					cancel=showRecursiveQuestion(this.context,ask.iconUrl,(response,remember)=>{done();answer(response,remember)});
				}else{
					const {dialog}=xfceMessageDialogNew(ask.spec,{
						iconSource:name=>ask.icons[name],
						toggled:active=>this.context.send('properties-event',{id,type:'toggled',request,active}),
					});
					cancel=()=>dialog.destroy();
					void runXfceMessageDialog(dialog,widget=>{this.context.mountTransient?.(widget)}).then(response=>{done();answer(response)});
				}
				entry.asks.add(cancel);
				return true;
			}
		}
		return true;
	}
	dispose():void{
		for(const record of [...this.dialogs.values()]){record.closing=true;record.view.dialog.destroy()}
		this.dialogs.clear();
	}
}
