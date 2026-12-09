// xfce4-panel e801d6e2, plugins/launcher/launcher-dialog.c and
// common/resources/launcher-dialog.glade, with the libxfce4ui 4.21.9
// XfceItemListView (xfce-item-list-view.c) the General tab is built from.
// GPL-2.0-or-later (launcher-dialog.c), LGPL-2.0-or-later (libxfce4ui).
// View side: the worker owns the items and runs the editor; this file keeps
// the dialog's own row store as upstream's XfceItemListStore does.
import {GtkBox,GtkButton,GtkCheckButton,GtkComboBoxText,GtkDialog,GtkEntry,GtkImage,GtkImageMenuItem,GtkLabel,GtkListStore,GtkMenu,GtkMessageDialog,GtkNotebook,GtkScrolledWindow,GtkTreeView,GtkTreeViewColumn,dragDestSet,dragSourceSet,type TreeCellRenderer} from '../../../../vgtk/index.ts';
import type {ConfiguredPlugin} from '../../panel-application.ts';
import type {LauncherItemState,LauncherPoolItem,LauncherState} from './launcher.ts';
import {addVisible,markupName,removeQuestion} from './launcher-dialog.ts';

// a row of the item store or the add store
export interface LauncherDialogRow {uid:string;uri:string;markup:string;icon:string;tooltip:string;editable:boolean}
export const itemRow=(item:LauncherItemState):LauncherDialogRow=>({uid:'item:'+item.serial,uri:item.uri,markup:item.markup,icon:item.dialogIcon,tooltip:item.tooltip,editable:item.editable});
export const poolRow=(item:LauncherPoolItem):LauncherDialogRow=>({uid:'pool:'+item.uri,uri:item.uri,markup:item.markup,icon:item.icon,tooltip:item.tooltip,editable:false});

type Send=(type:string,payload:Record<string,unknown>)=>void;
type Mount=(dialog:GtkDialog)=>()=>void;

interface MenuEntry {action:string;label:string;tooltip:string;icon:string;movement:boolean}
// xfce_item_list_view_read_model_flags (xfce-item-list-view.c:621) for
// REORDERABLE|ADDABLE|REMOVABLE|EDITABLE, then launcher_dialog_show's two items
const menuEntries:MenuEntry[]=[
	{action:'move-item-up',label:'Move up',tooltip:'Move currently selected item up by one row',icon:'go-up-symbolic',movement:true},
	{action:'move-item-down',label:'Move down',tooltip:'Move currently selected item down by one row',icon:'go-down-symbolic',movement:true},
	{action:'add-item',label:'Add new item',tooltip:'Add new item',icon:'list-add-symbolic',movement:false},
	{action:'remove-item',label:'Remove',tooltip:'Remove currently selected items',icon:'list-remove-symbolic',movement:false},
	{action:'edit-item',label:'Edit',tooltip:'Edit the currently selected item',icon:'document-edit-symbolic',movement:false},
	{action:'new-item',label:'Add a new empty item',tooltip:'Add a new empty item',icon:'document-new-symbolic',movement:false},
	{action:'new-link',label:'Add a new hyperlink',tooltip:'Add a new hyperlink',icon:'applications-internet-symbolic',movement:false},
];

// markup, icon, uid, tooltip (the parsed file name: COL_TOOLTIP of the add
// store, XFCE_ITEM_LIST_MODEL_COLUMN_TOOLTIP of the item list)
const store=()=>new GtkListStore(['string','string','string','string']);
const columns=(view:GtkTreeView)=>{
	// add-treeview "tooltip-column" 3 and xfce_item_list_view_init
	view.setTooltipColumn(3);
	const column=new GtkTreeViewColumn({title:'',expand:true,spacing:2});
	// "stock-size" GTK_ICON_SIZE_DND
	column.packStart({kind:'pixbuf',iconColumn:1,size:32} as TreeCellRenderer);
	column.packStart({kind:'text',markupColumn:0,ellipsize:'end'} as TreeCellRenderer,true);
	view.appendColumn(column);
};

export class LauncherDialogView extends GtkDialog {
	private rows:LauncherDialogRow[]=[];
	// dialog->items: what the last items_load put in the store
	private items:string[]=[];
	private itemsChanged:number;
	private readonly model=store();
	readonly tree:GtkTreeView;
	private readonly listButtons=new Map<string,GtkButton>();
	private readonly bindings=new Map<string,(value:unknown)=>void>();
	private readonly sensitiveOnMany:{setSensitive(v:boolean):void}[]=[];
	private updating=false;
	private icons:Record<string,string>={};
	private addDialog?:LauncherAddDialog;
	private addSearch='';
	private releaseAdd?:()=>void;
	private readonly releases:(()=>void)[]=[];
	constructor(readonly plugin:ConfiguredPlugin,state:LauncherState,private readonly send:Send,private readonly mount:Mount){
		// launcher-dialog.glade "dialog"
		super({title:'Launcher','default-width':350,'default-height':400,visible:true,'icon-name':'org.xfce.panel.launcher'});
		this.getActionArea().element.style.padding='6px 12px 12px 12px';
		this.itemsChanged=state.itemsChanged;
		const notebook=new GtkNotebook({visible:true,vexpand:true,'border-width':6});
		this.getContentArea().packStart(notebook,true,true);
		// XfceItemListView: tree and toolbar on the left, linked movement buttons right
		const itemView=new GtkBox({visible:true,orientation:'horizontal',spacing:6});
		const vbox=new GtkBox({visible:true,orientation:'vertical'});
		itemView.packStart(vbox,true,true);
		const scroll=new GtkScrolledWindow({visible:true,hexpand:true,vexpand:true,'hscrollbar-policy':'automatic','vscrollbar-policy':'automatic','shadow-type':'in'});
		this.tree=new GtkTreeView({model:this.model,'headers-visible':false,'selection-mode':'multiple',visible:true});
		columns(this.tree);
		scroll.add(this.tree);
		vbox.packStart(scroll,true,true);
		const toolbar=new GtkBox({visible:true,orientation:'horizontal'});toolbar.addCssClass('inline-toolbar');
		const movement=new GtkBox({visible:true,orientation:'vertical',vexpand:false});movement.addCssClass('linked');
		vbox.packStart(toolbar,false,false);
		itemView.packStart(movement,false,false);
		for(const entry of menuEntries){
			// label-visibility defaults to FALSE: icon-only buttons with tooltips
			const button=new GtkButton({visible:true,'tooltip-text':entry.tooltip,image:new GtkImage({visible:true,'pixel-size':16}),'always-show-image':true});
			button.element.setAttribute('aria-label',entry.label);
			button.connect('clicked',()=>this.activate(entry.action));
			(entry.movement?movement:toolbar).packStart(button,false,false);
			this.listButtons.set(entry.action,button);
		}
		notebook.appendPage(itemView,'General');
		// Advanced tab (launcher-dialog.glade vbox1)
		const advanced=new GtkBox({visible:true,orientation:'vertical',spacing:6,'border-width':6});
		this.check(advanced,'disable-tooltips','Disable tooltips','Select this option to disable the tooltips when moving over the panel button or menu items.');
		this.check(advanced,'show-label','Show label instead of icon');
		const moveFirst=this.check(advanced,'move-first','Show last used item in panel','Select this option to move the clicked menu item to the panel.');
		const row=new GtkBox({visible:true,orientation:'horizontal',spacing:12});
		const label=new GtkLabel({visible:true,label:'Arrow button position:',xalign:0});
		const combo=new GtkComboBoxText({visible:true});
		for(const [i,text] of ['Default','North','West','East','South','Inside Button'].entries())combo.append(String(i),text);
		row.packStart(label,false,true);row.packStart(combo,true,true);
		advanced.packStart(row,false,true);
		this.bindings.set('arrow-position',value=>combo.setProperty('active',typeof value==='number'?value:0));
		combo.connect('changed',()=>this.change('arrow-position',combo.getProperty<number>('active')));
		this.sensitiveOnMany.push(combo,moveFirst,label);
		notebook.appendPage(advanced,'Advanced');
		// help-button (response 1, secondary) and button2 (response 0)
		this.addButton('Help',1);
		this.addButton('Close',0);
		this.connect('response',(_,response:number)=>{
			if(response===1)this.send('plugin-help',{id:this.plugin.id});
			else this.destroy();
		});
		this.connect('destroy',()=>this.response0());
		this.tree.connect('selection-changed',()=>this.updateActions());
		this.tree.connect('row-activated',()=>{if(this.enabled('edit-item'))this.activate('edit-item');});
		// xfce_item_list_view_tree_key_released: Delete removes
		this.tree.element.addEventListener('keyup',event=>{if(event.key==='Delete'&&this.enabled('remove-item'))this.activate('remove-item');});
		this.tree.element.addEventListener('contextmenu',event=>this.contextMenu(event));
		this.setupDrag();
		this.updateProperties(plugin.properties);
		this.itemsLoad(state);
	}

	private check(box:GtkBox,key:string,label:string,tooltip?:string):GtkCheckButton{
		const widget=new GtkCheckButton({visible:true,label,'tooltip-text':tooltip??''});
		box.packStart(widget,false,true);
		this.bindings.set(key,value=>widget.setActive(value===true));
		widget.connect('toggled',()=>this.change(key,widget.getActive()));
		return widget;
	}
	private change(key:string,value:boolean|number):void{
		if(this.updating)return;
		this.send('plugin-property',{id:this.plugin.id,key,value});
	}

	// g_object_bind_property (... G_BINDING_BIDIRECTIONAL | G_BINDING_SYNC_CREATE)
	updateProperties(properties:ConfiguredPlugin['properties']):void{
		this.updating=true;
		try{for(const [key,set] of this.bindings)set(properties[key]);}
		finally{this.updating=false;}
	}

	setIcons(icons:Record<string,string>):void{
		this.icons=icons;
		for(const entry of menuEntries){
			const image=this.listButtons.get(entry.action)?.getProperty<GtkImage|undefined>('image');
			image?.setFromFile(icons[entry.icon]??'');
		}
	}

	private storeRows():void{
		const selected=this.tree.getSelectedPaths().map(path=>path[0]);
		this.model.clear();
		for(const row of this.rows)this.model.append([row.markup,row.icon,row.uid,row.tooltip]);
		for(const index of selected)if(index<this.rows.length)this.tree.selectPath([index]);
		this.updateActions();
	}

	// launcher_dialog_items_load (launcher-dialog.c:811)
	itemsLoad(state:LauncherState):void{
		const next=state.items.map(item=>'item:'+item.serial);
		if(JSON.stringify(next)!==JSON.stringify(this.items)){
			this.items=next;
			this.rows=state.items.map(itemRow);
			this.storeRows();
		}
		this.itemListChanged();
	}

	// the plugin's "items-changed" signal and each item's "changed" signal
	refresh(state:LauncherState):void{
		if(state.itemsChanged!==this.itemsChanged){this.itemsChanged=state.itemsChanged;this.itemsLoad(state);return;}
		// launcher_dialog_item_changed (launcher-dialog.c:684)
		let changed=false;
		for(const item of state.items){
			const index=this.rows.findIndex(row=>row.uid==='item:'+item.serial);
			if(index<0)continue;
			const row=itemRow(item);
			if(JSON.stringify(row)!==JSON.stringify(this.rows[index])){this.rows[index]=row;changed=true;}
		}
		if(changed)this.storeRows();
	}

	// launcher_dialog_item_list_changed (launcher-dialog.c:708)
	private itemListChanged():void{
		for(const widget of this.sensitiveOnMany)widget.setSensitive(this.rows.length>1);
	}

	private selected():number[]{return this.tree.getSelectedPaths().map(path=>path[0]).sort((a,b)=>a-b);}

	// xfce_item_list_view_update_actions (xfce-item-list-view.c:721)
	private enabled(action:string):boolean{
		const sel=this.selected();
		switch(action){
			case 'move-item-up':return sel.length===1&&sel[0]>0;
			case 'move-item-down':return sel.length===1&&sel[0]+1<this.rows.length;
			case 'edit-item':return sel.length===1&&this.rows[sel[0]]?.editable===true;
			case 'remove-item':return sel.length>0;
			default:return true;
		}
	}
	private updateActions():void{
		for(const [action,button] of this.listButtons)button.setSensitive(this.enabled(action));
	}

	private activate(action:string):void{
		if(!this.enabled(action))return;
		const sel=this.selected();
		switch(action){
			case 'move-item-up':case 'move-item-down':{
				// xfce_item_list_view_move_item, then "after-move-item" saves
				const to=action==='move-item-up'?sel[0]-1:sel[0]+1;
				this.moveRow(sel[0],to);
				this.tree.unselectAll();this.tree.setCursor([to]);this.tree.selectPath([to]);
				break;
			}
			// launcher_dialog_item_add (launcher-dialog.c:889)
			case 'add-item':this.showAddDialog();break;
			case 'remove-item':this.removeItems(sel);break;
			// launcher_dialog_item_edit (launcher-dialog.c:864)
			case 'edit-item':this.send('plugin-event',{id:this.plugin.id,event:'dialog-edit',value:this.rows[sel[0]].uri});break;
			// launcher_dialog_item_new and launcher_dialog_item_new_link
			case 'new-item':this.send('plugin-event',{id:this.plugin.id,event:'dialog-new',value:'Application'});break;
			case 'new-link':this.send('plugin-event',{id:this.plugin.id,event:'dialog-new',value:'Link'});break;
		}
	}

	private moveRow(from:number,to:number):void{
		const [row]=this.rows.splice(from,1);
		this.rows.splice(to,0,row);
		this.storeRows();
		this.treeSave();
	}

	// launcher_dialog_tree_save (launcher-dialog.c:441)
	private treeSave():void{
		this.items=this.rows.map(row=>row.uid);
		this.send('plugin-event',{id:this.plugin.id,event:'dialog-items',value:JSON.stringify(this.rows.map(row=>row.uri))});
	}

	// launcher_dialog_item_remove_items (launcher-dialog.c:902) and
	// xfce_item_list_view_remove_item: rows go last first, each removal saves
	private removeItems(indexes:number[]):void{
		const names=indexes.map(index=>markupName(this.rows[index]?.markup??''));
		const dialog=new GtkMessageDialog({visible:true,modal:true,'message-type':'question',text:removeQuestion(names),'secondary-text':'If you delete an item, it will be permanently removed'});
		dialog.addButton('Cancel',-9);
		dialog.addButton('Remove',-8);
		dialog.connect('response',(_,response:number)=>{
			dialog.destroy();
			if(response!==-8)return;
			for(const index of [...indexes].sort((a,b)=>b-a)){
				this.rows.splice(index,1);
				this.storeRows();
				this.treeSave();
			}
			this.tree.unselectAll();
			this.updateActions();
		});
		const release=this.mount(dialog);
		dialog.connect('destroy',release);
		dialog.present();
	}

	// xfce_item_list_view_tree_button_pressed: the secondary button opens
	// the context menu built from the same menu model as the buttons
	private contextMenu(event:MouseEvent):void{
		event.preventDefault();
		const menu=new GtkMenu();
		for(const entry of menuEntries){
			const mi=new GtkImageMenuItem({visible:true,label:entry.label,src:this.icons[entry.icon]??'',sensitive:this.enabled(entry.action),'tooltip-text':entry.tooltip});
			mi.connect('activate',()=>this.activate(entry.action));
			menu.append(mi);
		}
		menu.connect('deactivate',()=>queueMicrotask(()=>menu.destroy()));
		menu.popupAtPointer(event,this.tree);
	}

	// gtk_tree_view_get_dest_row_at_pos: the upper half of a row drops
	// before it, the lower half after it, below the rows at the end
	private dropPosition(y:number):number{
		const rect=this.tree.element.getBoundingClientRect();
		const rows=[...this.tree.element.querySelectorAll('tbody tr')];
		for(const [index,row] of rows.entries()){
			const box=row.getBoundingClientRect();
			if(rect.top+y>=box.top&&rect.top+y<box.bottom)return rect.top+y>=box.top+box.height/2?index+1:index;
		}
		return -1;
	}

	// gtk_tree_view_enable_model_drag_source/dest with list_drag_targets
	// and list_drop_targets, and launcher_dialog_tree_drag_data_received
	private setupDrag():void{
		this.releases.push(dragSourceSet(this.tree,()=>{
			const sel=this.selected();
			return sel.length?{type:'GTK_TREE_MODEL_ROW',value:String(sel[0])}:undefined;
		}));
		this.releases.push(dragDestSet(this.tree,['GTK_TREE_MODEL_ROW','text/uri-list'],({data,y})=>{
			const position=this.dropPosition(y);
			if(data.type==='GTK_TREE_MODEL_ROW'){
				// xfce_item_list_model drag_data_received moves the row
				const from=Number(data.value);
				let to=position<0?this.rows.length-1:position;
				if(to>from)to--;
				if(to!==from)this.moveRow(from,to);
				return true;
			}
			this.dropUris(data.value.split('\n'),position);
			return true;
		}));
		// text/uri-list from outside the document
		this.tree.element.addEventListener('dragover',event=>{if(event.dataTransfer?.types.includes('text/uri-list'))event.preventDefault();});
		this.tree.element.addEventListener('drop',event=>{
			const list=event.dataTransfer?.getData('text/uri-list');
			if(!list)return;
			event.preventDefault();
			const rect=this.tree.element.getBoundingClientRect();
			this.dropUris(list.split(/\r?\n/).filter(line=>line&&!line.startsWith('#')),this.dropPosition(event.clientY-rect.top));
		});
	}
	private dropUris(uris:string[],position:number):void{
		const desktop=uris.filter(uri=>uri.endsWith('.desktop'));
		if(desktop.length)this.send('plugin-event',{id:this.plugin.id,event:'dialog-resolve',value:JSON.stringify([desktop,position])});
	}
	// the rows garcon_menu_item_new_for_uri could read, inserted at position
	insertResolved(rows:LauncherDialogRow[],position:number):void{
		let at=position<0?this.rows.length:Math.min(position,this.rows.length);
		for(const row of rows)this.rows.splice(at++,0,row);
		this.storeRows();
		this.treeSave();
	}

	// launcher_dialog_add_populate_model: empty the store, then the pool
	private showAddDialog():void{
		if(!this.addDialog){
			const dialog=new LauncherAddDialog(this.addSearch,rows=>this.addResponse(rows));
			this.addDialog=dialog;
			this.releaseAdd=this.mount(dialog);
			dialog.connect('destroy',()=>{this.addSearch=dialog.search();this.addDialog=undefined;this.releaseAdd?.();this.releaseAdd=undefined;});
		}
		this.addDialog.setRows([]);
		this.send('plugin-event',{id:this.plugin.id,event:'dialog-pool',value:''});
		this.addDialog.present();
	}
	setPool(rows:LauncherDialogRow[]):void{this.addDialog?.setRows(rows);}

	// launcher_dialog_add_response (launcher-dialog.c:342) response 1
	private addResponse(rows:LauncherDialogRow[]):void{
		if(!rows.length)return;
		this.tree.unselectAll();
		for(const row of rows){
			this.rows.push(row);
		}
		this.storeRows();
		for(let i=this.rows.length-rows.length;i<this.rows.length;i++)this.tree.selectPath([i]);
		this.treeSave();
	}

	// launcher_dialog_response (launcher-dialog.c:621), any response but 1
	private response0():void{
		this.addDialog?.destroy();
		for(const release of this.releases.splice(0))release();
	}

	// xfce_dialog_show_error with this dialog as parent
	showError(primary:string,secondary:string):void{showErrorDialog(this.mount,primary,secondary);}
}

// launcher-dialog.glade "dialog-add"
export class LauncherAddDialog extends GtkDialog {
	private all:LauncherDialogRow[]=[];
	private shown:LauncherDialogRow[]=[];
	private readonly model=store();
	private readonly entry:GtkEntry;
	private readonly tree:GtkTreeView;
	private readonly addWidget:GtkButton;
	constructor(search:string,private readonly added:(rows:LauncherDialogRow[])=>void){
		super({title:'Add New Items','default-width':400,'default-height':400,visible:true,'icon-name':'list-add'});
		const vbox=new GtkBox({visible:true,orientation:'vertical',spacing:6,'border-width':6});
		this.getContentArea().packStart(new GtkLabel({visible:true,label:'Add one or more existing items to the launcher',xalign:0}),false,true);
		this.getContentArea().packStart(vbox,true,true);
		const hbox=new GtkBox({visible:true,orientation:'horizontal',spacing:12});
		hbox.packStart(new GtkLabel({visible:true,label:'Search:'}),false,true);
		this.entry=new GtkEntry({visible:true,text:search});
		hbox.packStart(this.entry,true,true);
		vbox.packStart(hbox,false,true);
		const scroll=new GtkScrolledWindow({visible:true,vexpand:true,'shadow-type':'etched-in'});
		this.tree=new GtkTreeView({model:this.model,'headers-visible':false,'selection-mode':'multiple',visible:true});
		columns(this.tree);
		scroll.add(this.tree);
		vbox.packStart(scroll,true,true);
		this.addWidget=this.addButton('Add',1);
		this.addWidget.setSensitive(false);
		this.addButton('Close',0);
		// launcher_dialog_add_selection_changed
		this.tree.connect('selection-changed',()=>this.addWidget.setSensitive(this.tree.getSelectedPaths().length>0));
		// double click on a row and Return both press button-add when sensitive
		this.tree.connect('row-activated',()=>{if(this.addWidget.getProperty<boolean>('sensitive'))this.response(1);});
		// gtk_tree_model_filter_refilter on every search change
		this.entry.connect('changed',()=>this.refilter());
		// launcher_dialog_add_drag_data_get: the selected rows as URIs
		dragSourceSet(this.tree,()=>{
			const rows=this.selectedRows();
			return rows.length?{type:'text/uri-list',value:rows.map(row=>row.uri).join('\n')}:undefined;
		});
		this.connect('response',(_,response:number)=>{
			if(response===1)this.added(this.selectedRows());
			// the store empties and the dialog hides, owned by the builder
			else{this.setRows([]);this.destroy();}
		});
	}
	search():string{return this.entry.getText();}
	private selectedRows():LauncherDialogRow[]{
		return this.tree.getSelectedPaths().map(path=>this.shown[path[0]]).filter((row):row is LauncherDialogRow=>row!==undefined);
	}
	// launcher_dialog_add_populate_model_idle and the COL_NAME ascending sort
	setRows(rows:LauncherDialogRow[]):void{
		this.all=[...rows].sort((a,b)=>a.markup.localeCompare(b.markup));
		this.refilter();
	}
	private refilter():void{
		const search=this.entry.getText();
		this.shown=this.all.filter(row=>addVisible(search,row.markup));
		this.model.clear();
		for(const row of this.shown)this.model.append([row.markup,row.icon,row.uid,row.tooltip]);
		this.addWidget.setSensitive(false);
	}
}

// xfce_dialog_show_error (xfce-dialogs.c:381)
export function showErrorDialog(mount:Mount,primary:string,secondary:string):void{
	const dialog=new GtkMessageDialog({visible:true,'message-type':'error',text:primary,'secondary-text':secondary});
	dialog.addButton('Close',-7);
	dialog.connect('response',()=>dialog.destroy());
	const release=mount(dialog);
	dialog.connect('destroy',release);
	dialog.present();
}

// one dialog per launcher plugin (panel_utils_builder_new presents an open one)
export class LauncherDialogs {
	private readonly dialogs=new Map<number,LauncherDialogView>();
	private readonly states=new Map<number,LauncherState>();
	// built: the rest of panel_utils_builder_new for a new dialog (its autohide handlers)
	constructor(private readonly send:Send,private readonly mount:Mount|undefined,private readonly built?:(id:number,dialog:LauncherDialogView)=>void){}
	open(plugin:ConfiguredPlugin):void{
		const existing=this.dialogs.get(plugin.id);
		if(existing){existing.present();return;}
		const state=this.states.get(plugin.id);
		if(!state||!this.mount)return;
		const dialog=new LauncherDialogView(plugin,state,this.send,this.mount);
		const release=this.mount(dialog);
		this.dialogs.set(plugin.id,dialog);
		dialog.connect('destroy',()=>{this.dialogs.delete(plugin.id);release();});
		this.built?.(plugin.id,dialog);
		this.send('plugin-event',{id:plugin.id,event:'dialog-icons',value:''});
		dialog.present();
	}
	// a snapshot or plugin-state for one launcher
	state(id:number,state:LauncherState,properties?:ConfiguredPlugin['properties']):void{
		this.states.set(id,state);
		const dialog=this.dialogs.get(id);
		if(!dialog)return;
		if(properties)dialog.updateProperties(properties);
		dialog.refresh(state);
	}
	// the plugin is gone from the configuration
	retain(ids:ReadonlySet<number>):void{
		for(const [id,dialog] of this.dialogs)if(!ids.has(id))dialog.destroy();
		for(const id of this.states.keys())if(!ids.has(id))this.states.delete(id);
	}
	receive(type:string,payload:Record<string,unknown>):boolean{
		const id=Number(payload.id);
		const dialog=this.dialogs.get(id);
		if(type==='launcher-pool'){dialog?.setPool((payload.rows as LauncherPoolItem[]).map(poolRow));return true;}
		if(type==='launcher-resolved'){dialog?.insertResolved((payload.rows as LauncherPoolItem[]).map(poolRow),Number(payload.position));return true;}
		if(type==='launcher-icons'){dialog?.setIcons(payload.icons as Record<string,string>);return true;}
		if(type==='launcher-error'){
			if(!this.mount)return true;
			if(payload.dialog===true&&dialog)dialog.showError(String(payload.primary),String(payload.secondary));
			else showErrorDialog(this.mount,String(payload.primary),String(payload.secondary));
			return true;
		}
		return false;
	}
	destroy():void{for(const dialog of [...this.dialogs.values()])dialog.destroy();this.dialogs.clear();}
}
