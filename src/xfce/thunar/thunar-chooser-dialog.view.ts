// Thunar 4.21.7 c5787ce8, thunar/thunar-chooser-dialog.c (view side):
// thunar_chooser_dialog_init, selection_func, context_menu, update_accept,
// the GtkFileChooserDialog of browse_clicked, button_press_event,
// notify_expanded, expand, popup_menu, row_activated and selection_changed.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// The worker (thunar-chooser-dialog.ts) owns the file, the chooser model and
// the GAppInfo calls; this view owns the widgets and sends the response.
import { GtkDialog } from '../../vgtk/widgets/window';
import { GtkBox } from '../../vgtk/widgets/box';
import { GtkButton } from '../../vgtk/widgets/button';
import { GtkCheckButton } from '../../vgtk/widgets/checkButton';
import { GtkEntry } from '../../vgtk/widgets/entry';
import { GtkExpander } from '../../vgtk/widgets/extra';
import { GtkImage } from '../../vgtk/widgets/image';
import { GtkLabel } from '../../vgtk/widgets/label';
import { GtkMenu, GtkMenuItem } from '../../vgtk/widgets/menu';
import { GtkScrolledWindow } from '../../vgtk/widgets/scrolledWindow';
import { GtkTreeStore, type TreePath } from '../../vgtk/widgets/treeStore';
import { GtkTreeView, GtkTreeViewColumn } from '../../vgtk/widgets/treeView';
import { GtkFileChooserDialog, GtkFileFilter } from '../../vgtk/widgets/chooser';
import type { GuestFileEntry } from '../../vgtk/platform/choosers';
import type { CloneValue, ProgramMessage, ViewContext } from '../../vgtk/shell';
import { showAppMessageDialog, type AppMessageDialogSpec } from './thunar-dialogs.view';
import type { ChooserResponse, ChooserState, ChooserViewRow } from './thunar-chooser-dialog';

const GTK_RESPONSE_DELETE_EVENT=-4,GTK_RESPONSE_ACCEPT=-3,GTK_RESPONSE_CANCEL=-6;
// THUNAR_CHOOSER_MODEL_COLUMN_NAME, _ICON, _APPLICATION, _STYLE and _WEIGHT
const COLUMN_NAME=0,COLUMN_ICON=1,COLUMN_APPLICATION=2,COLUMN_STYLE=3,COLUMN_WEIGHT=4;

export type ChooserViewEvent=
	|({type:'response'}&ChooserResponse)
	|{type:'closed';response:number}
	|{type:'remove'|'forget';path:number[]}
	|{type:'answer';request:number;response:number}
	|{type:'browse';command:string}
	|{type:'list';path:string;generation:number}
	|{type:'browse-chosen';filename:string};

// gtk_label_set_markup keeps the old text (here the empty initial one) when
// the markup does not parse, as it does for a file name with '<' or '&'
const markupParses=(markup:string)=>!new DOMParser().parseFromString('<markup>'+markup+'</markup>','application/xml').querySelector('parsererror');

// ThunarChooserDialog
export class ThunarChooserDialogView {
	readonly dialog:GtkDialog;
	private readonly headerImage:GtkImage;
	private readonly headerLabel:GtkLabel;
	readonly treeView:GtkTreeView;
	readonly customExpander:GtkExpander;
	readonly customEntry:GtkEntry;
	readonly customButton:GtkButton;
	readonly defaultButton:GtkCheckButton;
	readonly acceptButton:GtkButton;
	private store:GtkTreeStore;
	private rows:ChooserViewRow[]=[];
	private readonly send:(event:ChooserViewEvent)=>void;
	private menu?:GtkMenu;
	private responding=false;
	// the non-accept response that destroyed the dialog
	closedResponse=GTK_RESPONSE_DELETE_EVENT;
	constructor(state:ChooserState,send:(event:ChooserViewEvent)=>void){
		this.send=send;
		// setup basic window properties
		const dialog=this.dialog=new GtkDialog({title:state.title,'default-width':400,'default-height':420,'destroy-with-parent':true,modal:state.modal});
		Object.assign(dialog.getActionArea().element.style,{padding:'6px 10px 10px 10px',boxSizing:'border-box'});
		// create the main widget box
		const vbox=new GtkBox({orientation:'vertical','border-width':6,spacing:12,visible:true});
		Object.assign(vbox.element.style,{minWidth:'0',minHeight:'0',boxSizing:'border-box'});
		dialog.getContentArea().packStart(vbox,true,true,0);
		// create the header box
		const header=new GtkBox({orientation:'horizontal',spacing:6,visible:true});
		header.element.style.minWidth='0';
		vbox.packStart(header,false,false,0);
		// create the header image (gtk_image_set_from_gicon at GTK_ICON_SIZE_DIALOG)
		this.headerImage=new GtkImage({'pixel-size':48,visible:true});
		header.packStart(this.headerImage,false,false,0);
		// create the header label
		this.headerLabel=new GtkLabel({label:'',xalign:0,wrap:true,hexpand:true,visible:true});
		Object.assign(this.headerLabel.element.style,{minWidth:'0',maxWidth:'100%'});
		header.packStart(this.headerLabel,true,true,0);
		// create the view box
		const box=new GtkBox({orientation:'vertical',spacing:6,visible:true});
		box.element.style.minHeight='0';
		vbox.packStart(box,true,true,0);
		// create the scrolled window for the tree view; use height (not min-height)
		// for the 270px initial request so expanding the custom command box shrinks
		// the list instead of clipping the "Use as default" checkbox below it.
		const swin=new GtkScrolledWindow({'hscrollbar-policy':'automatic','vscrollbar-policy':'automatic',visible:true});
		swin.setShadowType('in');
		box.packStart(swin,true,true,0);
		swin.element.style.height='270px';
		swin.element.style.minHeight='80px';
		// create the tree view; the expanders are not shown
		this.treeView=new GtkTreeView({'headers-visible':false,'level-indentation':24,'show-expanders':false,visible:true});
		this.treeView.connect('button-press-event',(_sender:unknown,event:PointerEvent)=>this.buttonPressEvent(event));
		this.treeView.connect('popup-menu',(_sender:unknown,event:MouseEvent)=>{
			// a right click already ran button_press_event; this is the keyboard binding
			if(event.button!==2)this.contextMenu();
			return true;
		});
		this.treeView.connect('row-activated',(_sender:unknown,path:TreePath)=>this.rowActivated(path));
		swin.add(this.treeView);
		// append the tree view column: an XfceCellRendererIcon (size 24,
		// follow-state FALSE) and a text renderer with style and weight
		const column=new GtkTreeViewColumn({expand:true});
		column.packStart({kind:'pixbuf',iconColumn:COLUMN_ICON,size:24},false);
		column.packStart({kind:'text',textColumn:COLUMN_NAME,styleColumn:COLUMN_STYLE,weightColumn:COLUMN_WEIGHT},true);
		this.treeView.appendColumn(column);
		// create the "Custom command" expander; vgtk's GtkExpander has no
		// mnemonic label, so the "_c" accelerator is not available
		this.customExpander=new GtkExpander({label:'Use a custom command:','tooltip-text':'Use a custom command for an application that is not available from the above application list.',visible:true});
		this.customExpander.connect('notify::expanded',()=>this.notifyExpanded());
		box.packStart(this.customExpander,false,false,0);
		// create the "Custom command" box
		const hbox=new GtkBox({orientation:'horizontal',spacing:2,visible:true});
		this.customExpander.add(hbox);
		// create the "Custom command" entry; Enter answers the default
		// response through GtkDialog's key handling (activates-default)
		this.customEntry=new GtkEntry({visible:true});
		Object.assign(this.customEntry.element.style,{minWidth:'0',maxWidth:'100%'});
		Object.assign(this.customEntry.input.style,{minWidth:'0',width:'100%'});
		this.customEntry.connect('changed',()=>this.updateAccept());
		hbox.packStart(this.customEntry,true,true,0);
		// create the "Custom command" button
		this.customButton=new GtkButton({label:'_Browse...','use-underline':true,visible:true});
		this.customButton.connect('clicked',()=>this.send({type:'browse',command:this.customEntry.getText()}));
		hbox.packStart(this.customButton,false,false,0);
		// create the "Use as default for this kind of file" button; its
		// visibility is bound to the "open" property
		this.defaultButton=new GtkCheckButton({label:'Use as _default for this kind of file','use-underline':true,active:false,visible:state.open,'no-show-all':!state.open});
		box.packStart(this.defaultButton,false,false,0);
		// add the "Cancel" and the "Ok"/"Open" button
		dialog.addButton('_Cancel',GTK_RESPONSE_CANCEL);
		this.acceptButton=dialog.addButton(state.open?'_Open':'_OK',GTK_RESPONSE_ACCEPT);
		this.acceptButton.setSensitive(false);
		dialog.setDefaultResponse(GTK_RESPONSE_ACCEPT);
		// update the "Ok"/"Open" button and the custom entry whenever the tree selection changes
		this.treeView.setSelectionFunc((path,currentlySelected)=>this.selectionFunc(path,currentlySelected));
		this.treeView.connect('selection-changed',()=>this.selectionChanged());
		dialog.connect('response',(_sender:unknown,response:number)=>this.response(response));
		// the expander's "expanded" makes the tree view insensitive (G_BINDING_INVERT_BOOLEAN | G_BINDING_SYNC_CREATE)
		this.treeView.setSensitive(!this.customExpander.getExpanded());
		this.store=new GtkTreeStore(['gchararray','GIcon','GAppInfo','PangoStyle','PangoWeight']);
		this.setRows(state.rows);
		// thunar_show_chooser_dialog: the preselect check button
		if(state.defaultActive)this.defaultButton.setActive(true);
		this.updateHeader(state);
	}
	// thunar_chooser_dialog_update_header
	updateHeader(state:ChooserState):void{
		this.headerImage.setProperty('src',state.iconUrl);
		if(state.markup===null)this.headerLabel.setText('');
		else if(markupParses(state.markup))this.headerLabel.setMarkup(state.markup);
		if(state.browseTooltip!==null)this.customButton.setProperty('tooltip-text',state.browseTooltip);
		if(state.defaultTooltip!==null)this.defaultButton.setProperty('tooltip-text',state.defaultTooltip);
	}
	// gtk_tree_view_set_model with a new ThunarChooserModel, then thunar_chooser_dialog_expand
	private setRows(rows:ChooserViewRow[]):void{
		this.rows=rows;
		const store=new GtkTreeStore(['gchararray','GIcon','GAppInfo','PangoStyle','PangoWeight']);
		const add=(list:readonly ChooserViewRow[],parent?:ReturnType<GtkTreeStore['append']>)=>{
			for(const row of list){
				const iter=store.append([row.name,row.iconUrl,row.app,row.italic?'italic':undefined,row.weight],parent);
				add(row.children,iter);
			}
		};
		add(rows);
		this.treeView.setModel(store);
		this.store.dispose();this.store=store;
		this.expand();
	}
	private row(path:readonly number[]):ChooserViewRow|undefined{
		let list=this.rows,row:ChooserViewRow|undefined;
		for(const index of path){row=list[index];if(!row)return undefined;list=row.children;}
		return row;
	}
	private selectedPath():number[]|null{return this.treeView.getSelectedPaths()[0]??null;}

	// thunar_chooser_dialog_expand: the default, recommended and other rows
	private expand():void{
		for(let index=0;index<3&&index<this.rows.length;index++)this.treeView.expandToPath([index]);
	}
	// thunar_chooser_dialog_selection_func: only rows with an application
	// can become selected
	private selectionFunc(path:TreePath,currentlySelected:boolean):boolean{
		if(currentlySelected)return true;
		return this.row(path)?.app===true;
	}
	// thunar_chooser_dialog_update_accept
	updateAccept():void{
		let sensitive=false;
		if(this.customExpander.getExpanded()){
			// check if the user entered a valid custom command
			sensitive=this.customEntry.getText()!=='';
		}else{
			const path=this.selectedPath();
			// check if the selected row refers to a valid application
			if(path)sensitive=this.row(path)?.app===true;
		}
		this.acceptButton.setSensitive(sensitive);
	}
	// thunar_chooser_dialog_selection_changed
	private selectionChanged():void{
		const path=this.selectedPath();
		if(path){
			// setup the command as default for the custom command box
			const exec=this.row(path)?.executable;
			if(exec!=null)this.customEntry.setText(exec);
		}
		this.updateAccept();
	}
	// thunar_chooser_dialog_notify_expanded
	private notifyExpanded():void{
		const expanded=this.customExpander.getExpanded();
		this.treeView.setSensitive(!expanded);
		// clear the application selection whenever the expander is expanded
		if(expanded)this.treeView.unselectAll();
		this.updateAccept();
	}
	// thunar_chooser_dialog_row_activated
	private rowActivated(path:TreePath):void{
		if(this.row(path)?.app===true)this.dialog.response(GTK_RESPONSE_ACCEPT);
		else if(this.treeView.rowExpanded(path))this.treeView.collapseRow(path);
		else this.treeView.expandToPath(path);
	}
	// thunar_chooser_dialog_button_press_event
	private buttonPressEvent(event:PointerEvent):boolean{
		if(event.button!==2)return false;
		const rect=this.treeView.element.getBoundingClientRect();
		const path=this.treeView.getPathAtPos(event.clientX-rect.left,event.clientY-rect.top);
		if(!path)return false;
		// be sure to select exactly this row...
		this.treeView.unselectAll();
		this.treeView.selectPath(path);
		// ...and popup the context menu
		return this.contextMenu(event);
	}
	// thunar_chooser_dialog_context_menu
	private contextMenu(event?:PointerEvent):boolean{
		const path=this.selectedPath();
		if(!path)return false;
		const row=this.row(path);
		if(!row?.app)return false;
		this.menu?.popdown();
		const menu=this.menu=new GtkMenu();
		const remove=new GtkMenuItem({label:'_Remove Launcher','use-underline':true,sensitive:row.canDelete,visible:true});
		remove.connect('activate',()=>this.send({type:'remove',path}));
		menu.append(remove);
		const forget=new GtkMenuItem({label:'_Forget Association','use-underline':true,sensitive:row.canRemove,visible:true});
		forget.connect('activate',()=>this.send({type:'forget',path}));
		menu.append(forget);
		menu.connect('deactivate',()=>queueMicrotask(()=>{if(this.menu===menu)this.menu=undefined;menu.destroy();}));
		// thunar_gtk_menu_run: at the pointer, or at the widget for the keyboard
		if(event)menu.popupAtPointer(event,this.treeView);
		else menu.popupAtWidget(this.treeView);
		return true;
	}
	// the "response" class handler: the accept response goes to the worker,
	// which destroys the dialog when it is done; any other response destroys
	// it at once (g_signal_connect_after (dialog, "response", gtk_widget_destroy))
	private response(response:number):void{
		if(this.responding)return;
		if(response!==GTK_RESPONSE_ACCEPT){this.responding=true;this.closedResponse=response;this.dialog.destroy();return;}
		if(!this.acceptButton.getProperty('sensitive'))return;
		this.responding=true;
		this.send({type:'response',response,path:this.selectedPath(),expanded:this.customExpander.getExpanded(),command:this.customEntry.getText(),makeDefault:this.defaultButton.getActive()});
	}
	// gtk_tree_store_remove from thunar_chooser_model_remove
	removeRow(path:number[]):void{
		const iter=this.store.getIter(path);
		if(iter)this.store.remove(iter);
		const parent=path.length>1?this.row(path.slice(0,-1)):undefined;
		(parent?parent.children:this.rows).splice(path[path.length-1],1);
		this.updateAccept();
	}
	present():void{this.dialog.present();}
	dispose():void{this.menu?.popdown();this.menu=undefined;this.store.dispose();}
}

// thunar_chooser_dialog_browse_clicked from gtk_file_chooser_dialog_new on
export function showBrowseDialog(context:ViewContext,folder:string,filename:string|null,list:(path:string,generation:number)=>void,respond:(filename:string|null)=>void):{dialog:GtkFileChooserDialog;close:()=>void}{
	const chooser=new GtkFileChooserDialog({title:'Select an Application',action:'open',modal:true});
	// add file chooser filters
	const filter=(name:string,types:string[],patterns:string[])=>{
		const f=new GtkFileFilter();f.setName(name);
		for(const type of types)f.addMimeType(type);
		for(const pattern of patterns)f.addPattern(pattern);
		chooser.addFilter(f);
		return f;
	};
	filter('All Files',[],['*']);
	const executables=filter('Executable Files',['application/x-csh','application/x-executable','application/x-perl','application/x-python','application/x-ruby','application/x-shellscript'],['*.pl','*.py','*.rb','*.sh']);
	chooser.setFilter(executables);
	filter('Perl Scripts',['application/x-perl'],['*.pl']);
	filter('Python Scripts',['application/x-python'],['*.py']);
	filter('Ruby Scripts',['application/x-ruby'],['*.rb']);
	filter('Shell Scripts',['application/x-csh','application/x-shellscript'],['*.sh']);
	chooser.connect('folder-requested',(_sender:unknown,path:string,generation:number)=>list(path,generation));
	let closed=false,release:()=>void=()=>{};
	const close=(result:string|null)=>{if(closed)return;closed=true;release();chooser.destroy();respond(result);};
	chooser.connect('response',(_sender:unknown,response:number)=>close(response===GTK_RESPONSE_ACCEPT?chooser.getFilename()??null:null));
	try{
		if(!context.mountTransient)throw Error('no transient window host');
		release=context.mountTransient(chooser);chooser.present();
		// use the bindir as default folder; gtk_file_chooser_set_filename
		// shows the file's folder (vgtk's dialog cannot preselect the file)
		chooser.setCurrentFolder(filename?filename.slice(0,filename.lastIndexOf('/'))||'/':folder);
	}catch(error){close(null);throw error;}
	return {dialog:chooser,close:()=>close(null)};
}

// The chooser dialogs of one Thunar window view
export class ThunarChooserDialogsView {
	private readonly context:ViewContext;
	private readonly dialogs=new Map<number,{view:ThunarChooserDialogView;release:()=>void;closing:boolean;asks:Set<()=>void>;browse?:{dialog:GtkFileChooserDialog;close:()=>void}}>();
	constructor(context:ViewContext){this.context=context;}
	// handles the "chooser-*" messages of the worker
	receive(message:ProgramMessage):boolean{
		if(!message.type.startsWith('chooser-'))return false;
		const data=message.payload as {id?:number;[key:string]:unknown}|undefined;
		const id=data?.id;
		if(typeof id!=='number')return true;
		const entry=this.dialogs.get(id);
		const send=(event:ChooserViewEvent)=>this.context.send('chooser-event',{id,...event} as unknown as CloneValue,true);
		switch(message.type){
			case 'chooser-open':{
				if(entry||!this.context.mountTransient)return true;
				const view=new ThunarChooserDialogView(data as unknown as ChooserState,send);
				const record={view,release:()=>{},closing:false,asks:new Set<()=>void>(),browse:undefined as {dialog:GtkFileChooserDialog;close:()=>void}|undefined};
				this.dialogs.set(id,record);
				// gtk_widget_destroy from the window manager or a key binding
				view.dialog.connect('destroy',()=>{
					if(this.dialogs.get(id)!==record)return;
					this.dialogs.delete(id);record.release();view.dispose();
					record.browse?.close();
					for(const cancel of [...record.asks])cancel();
					if(!record.closing)this.context.send('chooser-event',{id,type:'closed',response:view.closedResponse});
				});
				try{record.release=this.context.mountTransient(view.dialog);view.present();}
				catch(error){this.dialogs.delete(id);view.dialog.destroy();throw error;}
				return true;
			}
			case 'chooser-remove':if(entry&&Array.isArray(data?.path))entry.view.removeRow(data.path as number[]);return true;
			case 'chooser-entry':if(entry&&typeof data?.text==='string')entry.view.customEntry.setText(data.text);return true;
			case 'chooser-destroy':if(entry){entry.closing=true;entry.view.dialog.destroy();}return true;
			case 'chooser-ask':{
				const request=data?.request,spec=data?.spec as AppMessageDialogSpec|undefined;
				if(typeof request!=='number'||!spec)return true;
				if(!entry){send({type:'answer',request,response:GTK_RESPONSE_DELETE_EVENT});return true;}
				let cancel:()=>void=()=>{};
				cancel=showAppMessageDialog(this.context,spec,response=>{entry.asks.delete(cancel);if(this.dialogs.has(id))send({type:'answer',request,response});});
				entry.asks.add(cancel);
				return true;
			}
			case 'chooser-browse':{
				if(!entry||entry.browse)return true;
				const folder=typeof data?.folder==='string'?data.folder:'/';
				const filename=typeof data?.filename==='string'?data.filename:null;
				entry.browse=showBrowseDialog(this.context,folder,filename,(path,generation)=>send({type:'list',path,generation}),chosen=>{
					entry.browse=undefined;
					if(chosen!==null&&this.dialogs.has(id))send({type:'browse-chosen',filename:chosen});
				});
				return true;
			}
			case 'chooser-directory':{
				const browse=entry?.browse?.dialog,path=String(data?.path??''),generation=Number(data?.generation);
				if(!browse)return true;
				if(typeof data?.error==='string')browse.setDirectoryError(path,data.error,generation);
				else browse.setDirectory(path,(data?.entries??[]) as unknown as GuestFileEntry[],generation);
				return true;
			}
		}
		return true;
	}
	dispose():void{
		for(const record of [...this.dialogs.values()]){record.closing=true;record.view.dialog.destroy();}
		this.dialogs.clear();
	}
}
