// Thunar 4.21.7 c5787ce8, thunar/thunar-renamer-dialog.c (widgets):
// thunar_renamer_dialog_init, _context_menu, _append_menu_item,
// _button_press_event, _popup_menu, _action_add_files (the chooser),
// _action_about (thunar_dialogs_show_about), the progress bar of
// thunar-renamer-progress.c and the *_init widgets of the thunar-sbr renamers
// (plugins/thunar-sbr/thunar-sbr-*-renamer.c), with thunarx_renamer_init's
// box. GPL-2.0-or-later and LGPL-2.0-or-later; see THUNAR.LICENSE.
// The worker (thunar-renamer-dialog.ts) owns the model and the renamers; this
// module builds the GtkDialog on vgtk and reports what the user does. Not in
// vgtk: GtkSeparatorToolItem (a GtkToolItem with a vertical separator stands
// in), GtkAboutDialog (a GtkDialog with its fields), per-row foreground and
// weight attributes (the New Name column uses Pango markup), tree view drag
// and drop, rubber banding and multiple selection in the file chooser.
import { GtkDialog } from '../../vgtk/widgets/window';
import { GtkBox } from '../../vgtk/widgets/box';
import { GtkButton } from '../../vgtk/widgets/button';
import { GtkCheckButton } from '../../vgtk/widgets/checkButton';
import { GtkEntry } from '../../vgtk/widgets/entry';
import { GtkGrid } from '../../vgtk/widgets/grid';
import { GtkImage } from '../../vgtk/widgets/image';
import { GtkLabel } from '../../vgtk/widgets/label';
import { GtkComboBoxText, GtkFrame, GtkNotebook, GtkToolbar, GtkToolButton, GtkToolItem } from '../../vgtk/widgets/misc';
import { GtkMenu, GtkImageMenuItem, GtkSeparatorMenuItem } from '../../vgtk/widgets/menu';
import { GtkProgressBar } from '../../vgtk/widgets/progressBar';
import { GtkScrolledWindow } from '../../vgtk/widgets/scrolledWindow';
import { GtkSeparator } from '../../vgtk/widgets/separator';
import { GtkSpinButton } from '../../vgtk/widgets/spinButton';
import { GtkTreeView, GtkTreeViewColumn } from '../../vgtk/widgets/treeView';
import { GtkListStore, type TreeIter } from '../../vgtk/widgets/treeStore';
import { GtkFileChooserDialog, GtkFileFilter } from '../../vgtk/widgets/chooser';
import type { GuestFileEntry } from '../../vgtk/platform/choosers';
import type { CloneValue, ProgramMessage, ViewContext } from '../../vgtk/shell';
import { xfceMessageDialogNew, runXfceMessageDialog } from '../libxfce4ui/xfce-dialogs.view';
import { showAppMessageDialog } from './thunar-dialogs.view';
import { labelSetA11yRelation } from './thunar-gtk-extensions.view';
import { markupEscape } from './thunar-permissions-chooser.view';
import { caseRenamerModeValues, dateModeValues, insertModeValues, numberModeValues, offsetModeValues, textModeValues } from './thunar-sbr-enum-types';
import type { GEnumValue, RenamerValue } from './thunarx-renamer';
import type { RenamerAsk, RenamerDialogRenamer, RenamerDialogRow, RenamerDialogState } from './thunar-renamer-dialog';

const GTK_RESPONSE_DELETE_EVENT=-4,GTK_RESPONSE_ACCEPT=-3,GTK_RESPONSE_APPLY=-10,GTK_RESPONSE_CLOSE=-7;
const G_MAXUINT=0xffffffff;
// PACKAGE VERSION_FULL and COPYRIGHT_YEAR of the wasm build (meson.build)
const VERSION_FULL='4.21.7',COPYRIGHT_YEAR='2026';

export type RenamerViewEvent={type:string;[key:string]:CloneValue};
type Emit=(event:RenamerViewEvent)=>void;

// a renamer page: thunarx_renamer_init's vertical box (border 12, spacing 6)
// and the widgets of the renamer's own _init
interface RenamerPage {root:GtkBox;apply(props:Record<string,RenamerValue>,invalid:boolean):void}
type SetProp=(name:string,value:RenamerValue)=>void;

// gtk_label_new_with_mnemonic
const mnemonicLabel=(text:string,xalign?:number)=>new GtkLabel({label:text,'use-underline':true,visible:true,...(xalign!==undefined?{xalign}:{})});
// gtk_combo_box_text_new filled with the translated value nicks
function enumCombo(values:readonly GEnumValue[]):GtkComboBoxText{
	const combo=new GtkComboBoxText({visible:true});
	for(const value of values)combo.appendText(value.nick);
	return combo;
}
// gtk_spin_button_new_with_range (0u, G_MAXUINT, 1u) with the renamers'
// width 4, right alignment, no digits, numeric and snapping to ticks
const offsetSpinner=()=>new GtkSpinButton({lower:0,upper:G_MAXUINT,step:1,digits:0,numeric:true,'snap-to-ticks':true,'width-chars':4,xalign:1,visible:true});

// the property bindings of a renamer page: a widget change sets the
// property; apply() moves a property value the widget does not show yet
class Bindings {
	private readonly appliers:((props:Record<string,RenamerValue>)=>void)[]=[];
	applying=false;
	private readonly set:SetProp;
	constructor(set:SetProp){this.set=set}
	combo(combo:GtkComboBoxText,name:string):void{
		combo.connect('changed',()=>{if(!this.applying)this.set(name,combo.getProperty<number>('active'))});
		this.appliers.push(props=>{if(combo.getProperty('active')!==props[name])combo.setProperty('active',props[name])});
	}
	entry(entry:GtkEntry,name:string):void{
		entry.connect('changed',()=>{if(!this.applying)this.set(name,entry.getText())});
		this.appliers.push(props=>{const text=String(props[name]??'');if(entry.getText()!==text)entry.setText(text)});
	}
	spin(spin:GtkSpinButton,name:string):void{
		spin.connect('value-changed',()=>{if(!this.applying)this.set(name,spin.getValueAsInt())});
		this.appliers.push(props=>{if(spin.getValueAsInt()!==props[name])spin.setValue(Number(props[name]))});
	}
	check(check:GtkCheckButton,name:string):void{
		check.connect('toggled',()=>{if(!this.applying)this.set(name,check.getActive())});
		this.appliers.push(props=>{if(check.getActive()!==props[name])check.setProperty('active',props[name]===true)});
	}
	apply(props:Record<string,RenamerValue>):void{
		this.applying=true;
		try{for(const applier of this.appliers)applier(props)}finally{this.applying=false}
	}
}
function page():GtkBox{return new GtkBox({orientation:'vertical','border-width':12,spacing:6,homogeneous:false,visible:true})}

// thunar_sbr_case_renamer_init
function casePage(set:SetProp):RenamerPage{
	const root=page(),b=new Bindings(set);
	const hbox=new GtkBox({orientation:'horizontal',spacing:12,visible:true});
	root.packStart(hbox,false,false,0);
	const label=mnemonicLabel('Con_vert to:');
	hbox.packStart(label,false,false,0);
	const combo=enumCombo(caseRenamerModeValues);b.combo(combo,'mode');
	hbox.packStart(combo,false,false,0);
	label.setMnemonicWidget(combo);labelSetA11yRelation(label,combo);
	return {root,apply:props=>b.apply(props)};
}
// thunar_sbr_date_renamer_init
function datePage(set:SetProp):RenamerPage{
	const root=page(),b=new Bindings(set);
	const grid=new GtkGrid({'row-spacing':6,'column-spacing':12,visible:true});
	root.packStart(grid,true,true,0);
	let label=mnemonicLabel('Insert _time:');
	grid.attach(label,0,0,1,1);
	let combo=enumCombo(dateModeValues);b.combo(combo,'mode');
	grid.attach(combo,1,0,1,1);
	label.setMnemonicWidget(combo);labelSetA11yRelation(label,combo);
	label=mnemonicLabel('_Format:');
	grid.attach(label,2,0,1,1);
	const entry=new GtkEntry({hexpand:true,visible:true,'tooltip-text':'The format describes the date and time parts to insert into the file name. For example, %Y will be substituted with the year, %m with the month and %d with the day. See the documentation of the date utility for additional information.'});
	b.entry(entry,'format');
	grid.attach(entry,3,0,1,1);
	label.setMnemonicWidget(entry);labelSetA11yRelation(label,entry);
	label=mnemonicLabel('_At position:');
	grid.attach(label,0,1,1,1);
	const hbox=new GtkBox({orientation:'horizontal',spacing:12,visible:true});
	grid.attach(hbox,1,1,3,1);
	const spinner=offsetSpinner();b.spin(spinner,'offset');
	hbox.packStart(spinner,false,false,0);
	label.setMnemonicWidget(spinner);
	combo=enumCombo(offsetModeValues);b.combo(combo,'offset-mode');
	hbox.packStart(combo,false,false,0);
	return {root,apply:props=>b.apply(props)};
}
// thunar_sbr_insert_renamer_init
function insertPage(set:SetProp):RenamerPage{
	const root=page(),b=new Bindings(set);
	const grid=new GtkGrid({'column-spacing':12,'row-spacing':6,visible:true});
	root.packStart(grid,true,true,0);
	let combo=enumCombo(insertModeValues);b.combo(combo,'mode');
	grid.attach(combo,0,0,1,1);
	let label=mnemonicLabel('_Text:');
	grid.attach(label,1,0,1,1);
	const entry=new GtkEntry({hexpand:true,visible:true});b.entry(entry,'text');
	grid.attach(entry,2,0,1,1);
	label.setMnemonicWidget(entry);labelSetA11yRelation(label,entry);
	label=mnemonicLabel('_At position:',1);
	grid.attach(label,0,1,2,1);
	const hbox=new GtkBox({orientation:'horizontal',spacing:12,visible:true});
	grid.attach(hbox,2,1,1,1);
	const spinner=offsetSpinner();b.spin(spinner,'offset');
	hbox.packStart(spinner,false,false,0);
	label.setMnemonicWidget(spinner);labelSetA11yRelation(label,spinner);
	combo=enumCombo(offsetModeValues);b.combo(combo,'offset-mode');
	hbox.packStart(combo,false,false,0);
	return {root,apply:props=>b.apply(props)};
}
// thunar_sbr_number_renamer_init; _update puts "error" on the start entry
function numberPage(set:SetProp):RenamerPage{
	const root=page(),b=new Bindings(set);
	const grid=new GtkGrid({'row-spacing':6,'column-spacing':12,visible:true});
	root.packStart(grid,false,false,0);
	let label=mnemonicLabel('_Number Format:');
	grid.attach(label,0,0,1,1);
	let combo=enumCombo(numberModeValues);b.combo(combo,'mode');
	grid.attach(combo,1,0,1,1);
	label.setMnemonicWidget(combo);labelSetA11yRelation(label,combo);
	const start=new GtkEntry({'max-length':8,'width-chars':3,xalign:1,hexpand:true,visible:true});b.entry(start,'start');
	grid.attach(start,3,0,1,1);
	label=mnemonicLabel('_Start With:');
	grid.attach(label,2,0,1,1);
	label.setMnemonicWidget(start);labelSetA11yRelation(label,start);
	label=mnemonicLabel('Text _Format:');
	grid.attach(label,0,1,1,1);
	combo=enumCombo(textModeValues);b.combo(combo,'text-mode');
	grid.attach(combo,1,1,1,1);
	label.setMnemonicWidget(combo);labelSetA11yRelation(label,combo);
	const entry=new GtkEntry({'width-chars':12,visible:true});b.entry(entry,'text');
	grid.attach(entry,3,1,1,1);
	label=mnemonicLabel('_Text:',1);
	grid.attach(label,2,1,1,1);
	label.setMnemonicWidget(entry);labelSetA11yRelation(label,entry);
	return {root,apply:(props,invalid)=>{b.apply(props);start.element.classList.toggle('error',invalid)}};
}
// thunar_sbr_remove_renamer_init; _update puts "error" on both spinners
function removePage(set:SetProp):RenamerPage{
	const root=page(),b=new Bindings(set);
	const grid=new GtkGrid({'column-spacing':12,'row-spacing':6,visible:true});
	root.packStart(grid,true,true,0);
	let label=mnemonicLabel('Remove _From Position:',1);
	grid.attach(label,0,0,1,1);
	const startSpinner=offsetSpinner();b.spin(startSpinner,'start-offset');
	grid.attach(startSpinner,1,0,1,1);
	label.setMnemonicWidget(startSpinner);labelSetA11yRelation(label,startSpinner);
	let combo=enumCombo(offsetModeValues);b.combo(combo,'start-offset-mode');
	grid.attach(combo,2,0,1,1);
	label=mnemonicLabel('_To Position:',1);
	grid.attach(label,0,1,1,1);
	const endSpinner=offsetSpinner();b.spin(endSpinner,'end-offset');
	grid.attach(endSpinner,1,1,1,1);
	label.setMnemonicWidget(endSpinner);labelSetA11yRelation(label,endSpinner);
	combo=enumCombo(offsetModeValues);b.combo(combo,'end-offset-mode');
	grid.attach(combo,2,1,1,1);
	return {root,apply:(props,invalid)=>{b.apply(props);for(const spinner of [startSpinner,endSpinner])spinner.element.classList.toggle('error',invalid)}};
}
// thunar_sbr_replace_renamer_init; without PCRE2 the regexp button is
// insensitive (gtk_widget_set_sensitive (button, utf8_regexp_supported))
function replacePage(set:SetProp,regexpSupported:boolean):RenamerPage{
	const root=page(),b=new Bindings(set);
	const grid=new GtkGrid({'column-spacing':12,'row-spacing':6,visible:true});
	root.packStart(grid,false,false,0);
	let label=mnemonicLabel('_Search For:',1);
	grid.attach(label,0,0,1,1);
	const pattern=new GtkEntry({hexpand:true,visible:true,'tooltip-text':'Enter the text to search for in the file names.'});b.entry(pattern,'pattern');
	grid.attach(pattern,1,0,1,1);
	label.setMnemonicWidget(pattern);labelSetA11yRelation(label,pattern);
	let button=new GtkCheckButton({label:'Regular _Expression','use-underline':true,visible:true,'tooltip-text':'If you enable this option, the pattern will be treated as a regular expression and matched using the Perl-compatible regular expressions (PCRE). Check the documentation for details about the regular expression syntax.'});
	b.check(button,'regexp');
	grid.attach(button,2,0,1,1);
	button.setSensitive(regexpSupported);
	label=mnemonicLabel('Replace _With:',0);
	grid.attach(label,0,1,1,1);
	const entry=new GtkEntry({hexpand:true,visible:true,'tooltip-text':'Enter the text that should be used as replacement for the pattern above.'});b.entry(entry,'replacement');
	grid.attach(entry,1,1,1,1);
	label.setMnemonicWidget(entry);labelSetA11yRelation(label,entry);
	button=new GtkCheckButton({label:'C_ase Sensitive Search','use-underline':true,visible:true,'tooltip-text':'If you enable this option, the pattern will be searched in a case-sensitive manner. The default is to use a case-insensitive search.'});
	b.check(button,'case-sensitive');
	grid.attach(button,2,1,1,1);
	return {root,apply:props=>b.apply(props)};
}
function renamerPage(renamer:RenamerDialogRenamer,set:SetProp):RenamerPage{
	switch(renamer.typeName){
		case 'ThunarSbrCaseRenamer':return casePage(set);
		case 'ThunarSbrDateRenamer':return datePage(set);
		case 'ThunarSbrInsertRenamer':return insertPage(set);
		case 'ThunarSbrNumberRenamer':return numberPage(set);
		case 'ThunarSbrRemoveRenamer':return removePage(set);
		case 'ThunarSbrReplaceRenamer':return replacePage(set,renamer.regexpSupported);
	}
	return {root:page(),apply:()=>{}};
}

// the New Name column: GtkCellRendererText "foreground" "Red" while
// "foreground-set" and the PANGO_WEIGHT_BOLD of a conflict
const newNameMarkup=(row:RenamerDialogRow)=>row.conflict?'<span foreground="Red" weight="bold">'+markupEscape(row.newName)+'</span>':markupEscape(row.newName);
// the list store columns
const COLUMN_ID=0,COLUMN_ICON=1,COLUMN_OLDNAME=2,COLUMN_NEWNAME=3;

// ThunarRenamerDialog
export class ThunarRenamerDialogView {
	readonly dialog:GtkDialog;
	private readonly emit:Emit;
	private readonly context:ViewContext;
	private readonly renameButton:GtkButton;
	private readonly toolbar:GtkToolbar;
	private readonly swin:GtkScrolledWindow;
	private readonly treeView:GtkTreeView;
	private readonly nameColumn:GtkTreeViewColumn;
	private readonly store=new GtkListStore(['gint','gchararray','gchararray','gchararray']);
	private readonly iters=new Map<number,TreeIter>();
	private readonly rbox:GtkBox;
	private readonly progress:GtkProgressBar;
	private readonly frame:GtkFrame;
	private readonly rcombo:GtkComboBoxText;
	private readonly mcombo:GtkComboBoxText;
	private readonly notebook:GtkNotebook;
	private readonly pages:RenamerPage[]=[];
	private readonly removeButton:GtkToolButton;
	private state:RenamerDialogState;
	private applying=false;
	private configured=false;
	private chooser?:GtkFileChooserDialog;
	private releaseChooser?:()=>void;
	private menu?:GtkMenu;
	private about?:GtkDialog;
	constructor(context:ViewContext,state:RenamerDialogState,emit:Emit){
		this.context=context;this.state=state;this.emit=emit;
		const icon=(name:string,size=16)=>new GtkImage({src:state.iconUrls[name]??'','icon-name':name,'pixel-size':size,visible:true});
		this.dialog=new GtkDialog({title:state.title,'default-width':state.width,'default-height':state.height});
		Object.assign(this.dialog.getActionArea().element.style,{padding:'6px 10px 10px 10px',boxSizing:'border-box'});
		// add the "Close" button
		const close=this.dialog.addButton('_Close',GTK_RESPONSE_DELETE_EVENT);
		close.setProperty('tooltip-text','Close this window, cancel further changes.');
		// add the "Rename" button, bound to the model's "can-rename"
		this.renameButton=this.dialog.addButton('_Rename',GTK_RESPONSE_APPLY);
		this.renameButton.setSensitive(state.canRename);
		this.dialog.setDefaultResponse(GTK_RESPONSE_APPLY);
		this.renameButton.setProperty('tooltip-text','Rename items listed above, keep this window open.');

		// the toolbar, visible when standalone
		this.toolbar=new GtkToolbar({visible:state.standalone,'no-show-all':true});
		const toolButton=(name:string,label:string,tooltip:string|null,action:()=>void)=>{
			const button=new GtkToolButton(icon(name),label);
			if(tooltip)button.setProperty('tooltip-text',tooltip);
			button.connect('clicked',action);
			button.showAll();
			this.toolbar.insert(button,-1);
			return button;
		};
		// GtkSeparatorToolItem
		const separator=()=>{const item=new GtkToolItem({visible:true});item.add(new GtkSeparator({orientation:'vertical',visible:true}));this.toolbar.insert(item,-1)};
		toolButton('list-add','_Add Files...','Include additional files in the list of files to be renamed',()=>this.addFiles());
		this.removeButton=toolButton('list-remove','',null,()=>this.removeFiles());
		separator();
		toolButton('edit-clear','Clear','Clear the file list below',()=>this.emit({type:'clear'}));
		separator();
		toolButton('help-about','_About','Display information about Thunar Bulk Rename',()=>this.showAbout());
		const content=this.dialog.getContentArea();
		content.packStart(this.toolbar,false,false,0);

		// create the main vbox
		const mbox=new GtkBox({orientation:'vertical',spacing:12,'border-width':6,visible:true});
		Object.assign(mbox.element.style,{minWidth:'0',minHeight:'0',boxSizing:'border-box'});
		content.packStart(mbox,true,true,0);
		// the scrolled window; Thunar's own preference for overlay scrolling
		this.swin=new GtkScrolledWindow({'hscrollbar-policy':'automatic','vscrollbar-policy':'automatic',visible:true});
		this.swin.setShadowType('etched-in');
		mbox.packStart(this.swin,true,true,0);
		// the tree view over the model; GTK_SELECTION_MULTIPLE
		this.treeView=new GtkTreeView({'selection-mode':'multiple',visible:true});
		this.treeView.setModel(this.store);
		this.swin.add(this.treeView);
		// the old name column: the file icon and the name, sortable by click
		this.nameColumn=new GtkTreeViewColumn({title:'Name',spacing:2,minWidth:100,width:250,sortable:true,iconColumn:COLUMN_ICON,iconSize:16,textColumn:COLUMN_OLDNAME,ellipsize:'end'});
		this.nameColumn.connect('clicked',()=>this.emit({type:'sort'}));
		this.treeView.appendColumn(this.nameColumn);
		// the new name column, red and bold for a conflict
		const column=new GtkTreeViewColumn({title:'New Name',minWidth:75,textColumn:-1,markupColumn:COLUMN_NEWNAME,ellipsize:'end'});
		this.treeView.appendColumn(column);
		this.treeView.connect('selection-changed',()=>this.emit({type:'selection',ids:this.selectedIds()}));
		this.treeView.connect('row-activated',()=>this.emit({type:'activate',ids:this.selectedIds()}));
		this.treeView.element.addEventListener('pointerdown',event=>this.buttonPress(event),true);
		this.treeView.element.addEventListener('contextmenu',event=>{event.preventDefault();this.contextMenu(event)});
		this.treeView.connect('key-press-event',(_sender,event:KeyboardEvent)=>{
			// thunar_renamer_dialog_popup_menu: Shift+F10 and the Menu key
			if(event.key==='ContextMenu'||event.key==='F10'&&event.shiftKey){this.contextMenu();return true}
			return false;
		});

		// the vbox for the renamer parameters
		const vbox=new GtkBox({orientation:'vertical',spacing:6,visible:true});
		mbox.packStart(vbox,false,false,0);
		this.rbox=new GtkBox({orientation:'horizontal',spacing:3,visible:true});
		vbox.packStart(this.rbox,false,false,0);
		// the rename progress bar
		this.progress=new GtkProgressBar({hexpand:true,visible:false,'no-show-all':true});
		vbox.packStart(this.progress,false,false,0);
		// the frame for the renamer widgets
		this.frame=new GtkFrame({'shadow-type':'etched-in',visible:true});
		vbox.packStart(this.frame,true,true,0);
		// the renamer combo, the help button and the mode combo
		this.rcombo=new GtkComboBoxText({visible:true});
		for(const renamer of state.renamers)this.rcombo.appendText(renamer.name);
		this.rbox.packStart(this.rcombo,false,false,0);
		const help=new GtkButton({visible:true,'tooltip-text':'Click here to view the documentation for the selected rename operation.'});
		help.connect('clicked',()=>this.emit({type:'help'}));
		help.add(icon('help-browser'));
		this.rbox.packStart(help,false,false,0);
		this.mcombo=new GtkComboBoxText({visible:true});
		for(const mode of state.modes)this.mcombo.appendText(mode);
		this.mcombo.connect('changed',()=>{if(!this.applying)this.emit({type:'mode',mode:this.mcombo.getProperty<number>('active')})});
		this.rbox.packEnd(this.mcombo,false,false,0);
		// the notebook with the renamers, page bound to the renamer combo
		this.notebook=new GtkNotebook({'show-tabs':false,'show-border':false,visible:true});
		this.frame.add(this.notebook);
		state.renamers.forEach((renamer,index)=>{
			const renamerPageWidgets=renamerPage(renamer,(name,value)=>this.emit({type:'prop',index,name,value}));
			this.pages.push(renamerPageWidgets);
			this.notebook.appendPage(renamerPageWidgets.root,'');
			renamerPageWidgets.apply(renamer.props,renamer.invalid);
		});
		this.rcombo.connect('changed',()=>{
			const active=this.rcombo.getProperty<number>('active');
			this.notebook.setCurrentPage(active);
			if(!this.applying)this.emit({type:'renamer',index:active});
		});

		// thunar_renamer_dialog_response; the window manager's close is
		// GTK_RESPONSE_DELETE_EVENT, which the response handler decides on
		this.dialog.connect('response',(_sender,response:number)=>{
			if(response===GTK_RESPONSE_APPLY&&!this.renameButton.getProperty('sensitive'))return;
			this.emit({type:'response',response});
		});
		this.dialog.connect('delete-event',()=>true);
		// thunar_renamer_configure_event: the size the user gives the dialog
		this.dialog.connect('configure-event',(_sender,box:{width:number;height:number})=>{
			if(!this.configured){this.configured=true;return}
			this.emit({type:'configure',width:box.width,height:box.height});
		});
		this.apply(state);
	}
	private selectedIds():number[]{
		return this.treeView.getSelectedPaths().map(path=>this.store.get<number>(this.store.getIter(path)!,COLUMN_ID));
	}
	// thunar_renamer_dialog_button_press_event: a click on no row without a
	// modifier unselects all rows; button 3 selects the row and pops up
	private buttonPress(event:PointerEvent):void{
		const rect=this.treeView.element.getBoundingClientRect();
		const path=this.treeView.getPathAtPos(event.clientX-rect.left,event.clientY-rect.top);
		const modifiers=event.ctrlKey||event.shiftKey||event.altKey||event.metaKey;
		if(!modifiers&&!path&&!(event.target instanceof Element&&event.target.closest('th')))this.treeView.unselectAll();
		if(event.button===2&&path){
			const iter=this.store.getIter(path);
			const selected=this.treeView.getSelectedPaths().some(p=>p[0]===path[0]);
			if(iter&&!selected){
				// we don't unselect all other items if Control is active
				if(!event.ctrlKey)this.treeView.unselectAll();
				this.treeView.selectPath(path);
			}
		}
	}
	// thunar_renamer_dialog_context_menu: the renamer's menu items (none from
	// thunar-sbr), Add Files, Remove File(s), and Properties. The open and
	// send to sections need ThunarActionManager, which is not ported.
	private contextMenu(event?:MouseEvent):void{
		this.menu?.popdown();
		const menu=new GtkMenu();this.menu=menu;
		const ids=this.selectedIds();
		const item=(label:string,tooltip:string,iconName:string,activate:()=>void,sensitive=true)=>{
			const menuItem=new GtkImageMenuItem({label,'use-underline':true,'tooltip-text':tooltip,src:this.state.iconUrls[iconName]??'','icon-name':iconName,visible:true,sensitive});
			menuItem.connect('activate',activate);
			menu.append(menuItem);
		};
		item('_Add Files...','Include additional files in the list of files to be renamed','list-add',()=>this.addFiles());
		item(ids.length===1?'Remove File':'Remove Files',ids.length===1?'Remove the selected file from the list of files to be renamed':'Remove the selected files from the list of files to be renamed','list-remove',()=>this.emit({type:'remove',ids}),ids.length>0);
		menu.append(new GtkSeparatorMenuItem({visible:true}));
		// THUNAR_MENU_SECTION_PROPERTIES, accel labels hidden
		item('_Properties...','View the properties of the selected file','document-properties',()=>this.emit({type:'properties',ids}));
		menu.connect('deactivate',()=>queueMicrotask(()=>{if(this.menu===menu)this.menu=undefined;menu.destroy()}));
		if(event)menu.popupAtPointer(event,this.treeView,event);
		else menu.popupAtWidget(this.treeView,'north-west','north-west');
	}
	// thunar_renamer_dialog_action_remove_files
	private removeFiles():void{this.emit({type:'remove',ids:this.selectedIds()})}
	// thunar_renamer_dialog_action_add_files: one file per run, since the
	// vgtk chooser has no multiple selection; the custom audio and video
	// filters become "audio/*" and "video/*" MIME filters
	private addFiles():void{
		if(this.chooser||!this.context.mountTransient)return;
		const chooser=new GtkFileChooserDialog({title:'Select files to rename',action:'open',modal:true});
		const filter=(name:string,add:(f:GtkFileFilter)=>void)=>{const f=new GtkFileFilter();f.setName(name);add(f);chooser.addFilter(f)};
		filter('All Files',f=>f.addPattern('*'));
		filter('Audio Files',f=>f.addMimeType('audio/*'));
		filter('Image Files',f=>f.addPixbufFormats());
		filter('Video Files',f=>f.addMimeType('video/*'));
		chooser.connect('folder-requested',(_sender,path:string,generation:number)=>this.emit({type:'chooser-folder',path,generation}));
		chooser.connect('response',(_sender,response:number)=>{
			const uri=response===GTK_RESPONSE_ACCEPT?chooser.getUri():undefined;
			const folder=chooser.getCurrentFolder();
			this.closeChooser();
			if(uri)this.emit({type:'add-files',uris:[uri],folder:'file://'+folder.split('/').map(encodeURIComponent).join('/')});
		});
		this.chooser=chooser;
		this.releaseChooser=this.context.mountTransient(chooser);
		chooser.present();
		chooser.requestFolder(this.state.currentFolder??'/');
	}
	private closeChooser():void{
		const chooser=this.chooser;
		if(!chooser)return;
		this.chooser=undefined;
		this.releaseChooser?.();this.releaseChooser=undefined;
		chooser.destroy();
	}
	// the worker's listing for the chooser
	folder(data:{path:string;generation:number;entries?:GuestFileEntry[];error?:string}):void{
		if(!this.chooser)return;
		if(data.entries)this.chooser.setDirectory(data.path,data.entries,data.generation);
		else this.chooser.setDirectoryError(data.path,data.error??'',data.generation);
	}
	// thunar_dialogs_show_about (gtk_show_about_dialog): program "Bulk Rename"
	private showAbout():void{
		if(this.about||!this.context.mountTransient)return;
		const about=new GtkDialog({title:'About Bulk Rename',resizable:false,'default-width':380,'destroy-with-parent':true});
		Object.assign(about.getActionArea().element.style,{padding:'6px 10px 10px 10px',boxSizing:'border-box'});
		const box=new GtkBox({orientation:'vertical',spacing:8,'border-width':12,visible:true});
		box.packStart(new GtkImage({'icon-name':'org.xfce.thunar','pixel-size':128,visible:true}),false,false,0);
		const name=new GtkLabel({visible:true});
		name.setMarkup('<span size="xx-large" weight="bold">'+markupEscape('Bulk Rename '+VERSION_FULL)+'</span>');
		box.packStart(name,false,false,0);
		box.packStart(new GtkLabel({label:'Thunar Bulk Rename is a powerful and extensible\ntool to rename multiple files at once.',justify:'center',visible:true}),false,false,0);
		const website=new GtkLabel({visible:true});
		website.setMarkup('<a href="https://docs.xfce.org/xfce/thunar/start">Website</a>');
		box.packStart(website,false,false,0);
		box.packStart(new GtkLabel({label:'Copyright © 2004-2011 Benedikt Meurer\nCopyright © 2009-2011 Jannis Pohlmann\nCopyright © 2009-2012 Nick Schermer\nCopyright © 2017-2022 Andre Miranda\nCopyright © 2017-'+COPYRIGHT_YEAR+' Alexander Schwinn',justify:'center',visible:true}),false,false,0);
		const credits=new GtkLabel({label:'Created by\nBenedikt Meurer <benny@xfce.org>\nJannis Pohlmann <jannis@xfce.org>\nNick Schermer <nick@xfce.org>\n\nDocumented by\nBenedikt Meurer <benny@xfce.org>\nJannis Pohlmann <jannis@xfce.org>\nNick Schermer <nick@xfce.org>\n\nArtwork by\nYoung Hahn <youngjin.hahn@gmail.com>',justify:'center',visible:false,'no-show-all':true});
		box.packStart(credits,false,false,0);
		about.getContentArea().packStart(box,true,true,0);
		about.addButton('C_redits',1);
		about.addButton('_Close',GTK_RESPONSE_CLOSE);
		let release:()=>void=()=>{};
		about.connect('response',(_sender,response:number)=>{
			if(response===1){credits.setVisible(!credits.getProperty('visible'));return}
			release();this.about=undefined;about.destroy();
		});
		this.about=about;
		release=this.context.mountTransient(about);
		about.present();
	}

	apply(state:RenamerDialogState):void{
		this.state=state;
		this.applying=true;
		try{
			this.dialog.setProperty('title',state.title);
			this.toolbar.setVisible(state.standalone);
			this.renameButton.setSensitive(state.canRename);
			this.applyRows(state.rows);
			// the name column's sort indicator
			this.nameColumn.setProperty('sortOrder',state.sortIndicator?(state.sortOrder===0?'ascending':'descending'):undefined);
			if(this.rcombo.getProperty('active')!==state.active){this.rcombo.setProperty('active',state.active);this.notebook.setCurrentPage(state.active)}
			if(this.mcombo.getProperty('active')!==state.mode)this.mcombo.setProperty('active',state.mode);
			state.renamers.forEach((renamer,index)=>this.pages[index]?.apply(renamer.props,renamer.invalid));
			// the "visible" bindings of the progress bar
			const busy=state.progress.visible;
			this.progress.setVisible(busy);
			this.progress.setProperty('text',state.progress.text);
			this.progress.setProperty('fraction',state.progress.fraction);
			this.rbox.setVisible(!busy);
			this.swin.setSensitive(!busy);
			this.toolbar.setSensitive(!busy);
			this.frame.setSensitive(!busy);
		}finally{this.applying=false}
	}
	// keeps row identity (and with it the selection) across updates
	private applyRows(rows:readonly RenamerDialogRow[]):void{
		const wanted=new Set(rows.map(row=>row.id));
		for(const [id,iter] of [...this.iters])if(!wanted.has(id)){this.store.remove(iter);this.iters.delete(id)}
		rows.forEach((row,index)=>{
			const iter=this.iters.get(row.id);
			const values=[row.id,row.iconUrl,row.oldName,newNameMarkup(row)];
			if(!iter){this.iters.set(row.id,this.store.insert(index,values));return}
			values.forEach((value,column)=>this.store.set(iter,column,value));
		});
		const current=this.store.getRows().map(iter=>this.store.get<number>(iter,COLUMN_ID));
		if(current.some((id,index)=>id!==rows[index]?.id))this.store.reorder(rows.map(row=>current.indexOf(row.id)));
	}
	// a renamer property the worker changed (load or normalization)
	applyProp(index:number,name:string,value:RenamerValue):void{
		const renamer=this.state.renamers[index];
		if(!renamer)return;
		renamer.props[name]=value;
		this.pages[index]?.apply(renamer.props,renamer.invalid);
	}
	present():void{this.dialog.present()}
	dispose():void{
		this.closeChooser();
		this.menu?.destroy();this.menu=undefined;
		this.about?.destroy();this.about=undefined;
	}
}

// The renamer dialogs of one Thunar window view
export class ThunarRenamerDialogsView {
	private readonly context:ViewContext;
	private readonly dialogs=new Map<number,{view:ThunarRenamerDialogView;release:()=>void;closing:boolean;asks:Set<()=>void>}>();
	constructor(context:ViewContext){this.context=context}
	// handles the "renamer-*" messages of the worker
	receive(message:ProgramMessage):boolean{
		if(!message.type.startsWith('renamer-'))return false;
		const data=message.payload as {id?:number;value?:unknown}|undefined;
		const id=data?.id;
		if(typeof id!=='number')return true;
		const entry=this.dialogs.get(id);
		const value=data?.value as Record<string,unknown>|null|undefined;
		switch(message.type){
			case 'renamer-open':{
				if(entry||!value||!this.context.mountTransient)return true;
				const send=(event:RenamerViewEvent)=>this.context.send('renamer-event',{id,...event},true);
				const view=new ThunarRenamerDialogView(this.context,value as unknown as RenamerDialogState,send);
				const record={view,release:()=>{},closing:false,asks:new Set<()=>void>()};
				this.dialogs.set(id,record);
				// destroy-with-parent and the window manager: the worker
				// drops the dialog
				view.dialog.connect('destroy',()=>{
					if(this.dialogs.get(id)!==record)return;
					this.dialogs.delete(id);view.dispose();
					for(const cancel of [...record.asks])cancel();
					if(!record.closing)this.context.send('renamer-event',{id,type:'closed'});
				});
				try{record.release=this.context.mountTransient(view.dialog);view.present()}
				catch(error){this.dialogs.delete(id);view.dialog.destroy();throw error}
				return true;
			}
			case 'renamer-state':if(entry&&value)entry.view.apply(value as unknown as RenamerDialogState);return true;
			case 'renamer-props':if(entry&&value)entry.view.applyProp(Number(value.index),String(value.name),value.value as RenamerValue);return true;
			case 'renamer-folder':if(entry&&value)entry.view.folder(value as unknown as {path:string;generation:number;entries?:GuestFileEntry[];error?:string});return true;
			case 'renamer-destroy':if(entry){entry.closing=true;entry.release();entry.view.dialog.destroy()}return true;
			case 'renamer-ask':{
				const request=value?.request,ask=value?.ask as RenamerAsk|undefined;
				if(typeof request!=='number'||!ask)return true;
				const answer=(response:number)=>{if(this.dialogs.has(id))this.context.send('renamer-event',{id,type:'answer',request,response})};
				if(!entry){answer(GTK_RESPONSE_DELETE_EVENT);return true}
				let cancel:()=>void=()=>{};
				const done=()=>{entry.asks.delete(cancel)};
				if(ask.kind==='message')cancel=showAppMessageDialog(this.context,ask.spec,response=>{done();answer(response)});
				else{
					const {dialog}=xfceMessageDialogNew(ask.spec,{
						iconSource:name=>ask.icons[name],
						toggled:active=>this.context.send('renamer-event',{id,type:'toggled',request,active}),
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
