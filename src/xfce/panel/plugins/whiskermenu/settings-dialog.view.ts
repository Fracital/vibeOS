// xfce4-whiskermenu-plugin 2.10.1, panel-plugin/settings-dialog.cpp and
// command-edit.cpp.
// Copyright (C) 2013-2025 Graeme Gott <graeme@gottcode.org>. GPL-2.0-or-later.
// Each control writes through the worker, which stores the xfconf property
// as the wm_settings assignment does.
import {panelIconChooserRun} from '../../icon-chooser.view.ts';
import {
	GtkBox,GtkButton,GtkCheckButton,GtkComboBoxText,GtkDialog,GtkEntry,GtkFrame,GtkGrid,GtkImage,GtkLabel,GtkListStore,
	GtkMessageDialog,GtkNotebook,GtkRadioButton,GtkScale,GtkScrolledWindow,GtkSpinButton,GtkTreeView,GtkTreeViewColumn,type GtkWidget,
} from '../../../../vgtk/index.ts';
import {iconSizeGetStrings} from './icon-size.ts';
import {DefaultCategory,ViewMode} from './settings.ts';
import type {WhiskerSearchActionData,WhiskerState} from './whiskermenu-types.ts';

const mnemonic=(text:string)=>text.replace(/_(.)/g,'$1');
// Plugin::ButtonStyle
export const ShowIcon=1,ShowText=2;

export interface SettingsDialogHost {
	state():WhiskerState;
	send(event:string,value?:unknown):void;
	presentDialog(dialog:GtkDialog):void;
	// the panel's guest GtkFileChooserDialog (open action) starting in
	// folder with filename selected; done gets the accepted filename
	chooseFile?(title:string,folder:string,filename:string|null,done:(filename:string)=>void):void;
}

// make_aligned_frame: a bold label over content indented 12 pixels
function makeAlignedFrame(text:string,content:GtkWidget):GtkFrame{
	const label=new GtkLabel({visible:true,'use-markup':true});
	label.setMarkup('<b>'+text.replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]!))+'</b>');
	const frame=new GtkFrame({visible:true,'shadow-type':'none','label-widget':label});
	content.setProperty('margin-start',12);
	content.setProperty('margin-top',6);
	frame.add(content);
	return frame;
}

export class SettingsDialog extends GtkDialog {
	private s;
	private buttonStyle:number;
	private showDescriptions!:GtkCheckButton;
	private showCategoryNames!:GtkCheckButton;
	private positionCategoriesAlternate!:GtkCheckButton;
	private buttonSingleRow!:GtkCheckButton;
	private styleCombo!:GtkComboBoxText;
	private iconImage!:GtkImage;
	private displayFavorites!:GtkRadioButton;
	private displayRecent!:GtkRadioButton;
	private searchActions:WhiskerSearchActionData[];
	private readonly actionsModel=new GtkListStore(['string','string']);
	private actionsView!:GtkTreeView;
	private actionRemove!:GtkButton;
	private actionName!:GtkEntry;
	private actionPattern!:GtkEntry;
	private actionCommand!:GtkEntry;
	private actionRegex!:GtkCheckButton;
	private loadingAction=false;
	constructor(private readonly host:SettingsDialogHost){
		super({title:'Whisker Menu',visible:true,'icon-name':'org.xfce.panel.whiskermenu'});
		const state=host.state();
		this.s={...state.settings};
		this.buttonStyle=(this.s.buttonIconVisible?ShowIcon:0)|(this.s.buttonTitleVisible?ShowText:0);
		this.searchActions=state.settings.searchActions.map(action=>({...action}));
		this.addButton('Help',-11);
		this.addButton('Close',-7);
		this.connect('response',(_:unknown,response:number)=>this.onResponse(response));
		// create tabs
		const notebook=new GtkNotebook({visible:true});
		notebook.appendPage(this.initGeneralTab(),new GtkLabel({visible:true,label:'General'}));
		notebook.appendPage(this.initAppearanceTab(),new GtkLabel({visible:true,label:'Appearance'}));
		notebook.appendPage(this.initBehaviorTab(),new GtkLabel({visible:true,label:'Behavior'}));
		notebook.appendPage(this.initCommandsTab(),new GtkLabel({visible:true,label:'Commands'}));
		notebook.appendPage(this.initSearchActionsTab(),new GtkLabel({visible:true,label:'Search Actions'}));
		// add tabs to dialog
		const vbox=new GtkBox({visible:true,orientation:'vertical',spacing:8,'margin-start':6,'margin-end':6,'margin-top':6,'margin-bottom':6});
		vbox.packStart(notebook,true,true);
		this.getContentArea().packStart(vbox,true,true);
		this.connect('destroy',()=>host.send('search-actions-save'));
	}
	private set(key:string,value:unknown,reload=false):void{
		(this.s as Record<string,unknown>)[key]=value;
		this.host.send('setting',{key,value,reload});
	}
	// Plugin::set_button_style
	private setButtonStyle(style:number):void{
		this.buttonStyle=style;
		this.s.buttonIconVisible=(style&ShowIcon)!==0;
		this.s.buttonTitleVisible=(style&ShowText)!==0;
		this.host.send('button-style',style);
	}
	// choose_icon
	private chooseIcon():void{
		// xfce_icon_chooser_dialog_new with m_window as parent, Cancel and OK
		// (ACCEPT, the default); gtk_dialog_run, then the icon on ACCEPT
		panelIconChooserRun(this.s.buttonIconName,dialog=>this.host.presentDialog(dialog),icon=>{
			// gtk_image_set_from_icon_name (GTK_ICON_SIZE_DIALOG), Plugin::set_button_icon_name
			this.iconImage.setProperty('icon-name',icon);
			this.s.buttonIconName=icon;
			this.host.send('button-icon',icon);
		},Boolean(this.getProperty('modal')),'Select an Icon');
	}
	private selectedAction():number{
		const path=this.actionsView.getSelectedPaths()[0];
		return path?path[0]:-1;
	}
	private addAction():void{
		// add to action list and model
		this.searchActions.push({name:'',pattern:'',command:'',regex:false});
		this.host.send('search-action-add');
		this.actionsModel.append(['','']);
		this.actionsView.setCursor([this.searchActions.length-1]);
		this.loadSelectedAction();
		// make sure editing is allowed
		for(const widget of [this.actionRemove,this.actionName,this.actionPattern,this.actionCommand,this.actionRegex])widget.setSensitive(true);
	}
	private removeAction():void{
		const index=this.selectedAction();
		if(index<0)return;
		const action=this.searchActions[index];
		// confirm removal (xfce_dialog_confirm)
		const confirm=new GtkMessageDialog({visible:true,modal:true,'message-type':'question',buttons:'cancel',text:'Remove action "'+action.name+'"?','secondary-text':'The action will be deleted permanently.'});
		confirm.addButton('Delete',-3);
		confirm.connect('response',(_:unknown,response:number)=>{
			confirm.destroy();
			if(response!==-3)return;
			const iter=this.actionsModel.getRows()[index];
			if(iter)this.actionsModel.remove(iter);
			this.searchActions.splice(index,1);
			this.host.send('search-action-remove',index);
			// select next action, or the previous one at the end
			const rows=this.actionsModel.getRows().length;
			if(rows){
				this.actionsView.setCursor([index<rows?index:index-1]);
				this.loadSelectedAction();
			}else{
				this.loadingAction=true;
				this.actionName.setText('');this.actionPattern.setText('');this.actionCommand.setText('');this.actionRegex.setActive(false);
				this.loadingAction=false;
				for(const widget of [this.actionRemove,this.actionName,this.actionPattern,this.actionCommand,this.actionRegex])widget.setSensitive(false);
			}
		});
		this.host.presentDialog(confirm);
	}
	// SettingsDialog::response
	private onResponse(response:number):void{
		if(response===-11){this.host.send('help');return;}
		if(this.buttonStyle===ShowText&&!this.s.buttonTitle){
			this.s.buttonTitle=this.host.state().buttonTitleDefault;
			this.host.send('button-title',this.s.buttonTitle);
		}
		this.host.send('commands-check');
		if(response===-7||response===-4)this.destroy();
	}
	private initGeneralTab():GtkWidget{
		const page=new GtkGrid({visible:true,'column-spacing':12,'row-spacing':6,'margin-start':12,'margin-end':12,'margin-top':12,'margin-bottom':12});
		// create box to display view layout
		const displayBox=new GtkBox({visible:true,orientation:'horizontal',halign:'center',hexpand:false,homogeneous:true,'margin-bottom':12});
		page.attach(displayBox,0,0,2,1);
		const viewButton=(label:string,icon:string,group?:GtkRadioButton)=>{
			const button=new GtkRadioButton({visible:true,label:mnemonic(label),group,'draw-indicator':false});
			button.setProperty('image',new GtkImage({visible:true,'icon-name':icon,'pixel-size':32}));
			button.setProperty('image-position','top');
			displayBox.packStart(button,true,true);
			return button;
		};
		const icons=viewButton('Show as _icons','view-list-icons');
		const list=viewButton('Show as lis_t','view-list-compact',icons);
		const tree=viewButton('Show as t_ree','view-list-tree',list);
		if(this.s.viewMode===ViewMode.ViewAsIcons)icons.setActive(true);
		else if(this.s.viewMode===ViewMode.ViewAsTree)tree.setActive(true);
		else list.setActive(true);
		const viewMode=(button:GtkRadioButton,mode:number)=>button.connect('toggled',()=>{
			if(!button.getActive())return;
			this.set('viewMode',mode,true);
			this.showDescriptions.setSensitive(mode!==ViewMode.ViewAsIcons);
		});
		viewMode(icons,ViewMode.ViewAsIcons);viewMode(list,ViewMode.ViewAsList);viewMode(tree,ViewMode.ViewAsTree);
		// add option to use generic names
		const generic=new GtkCheckButton({visible:true,label:'Show generic application names',active:!this.s.launcherShowName});
		page.attach(generic,0,1,2,1);
		generic.connect('toggled',()=>this.set('launcherShowName',!generic.getActive(),true));
		// add option to hide category names
		this.showCategoryNames=new GtkCheckButton({visible:true,label:'Show category names',active:this.s.categoryShowName});
		page.attach(this.showCategoryNames,0,2,2,1);
		this.showCategoryNames.setSensitive(this.s.categoryIconSize!==-1&&!this.s.positionCategoriesHorizontal);
		this.showCategoryNames.connect('toggled',()=>this.set('categoryShowName',this.showCategoryNames.getActive()));
		// add option to hide tooltips
		const tooltips=new GtkCheckButton({visible:true,label:'Show application tooltips',active:this.s.launcherShowTooltip});
		page.attach(tooltips,0,3,2,1);
		tooltips.connect('toggled',()=>this.set('launcherShowTooltip',tooltips.getActive()));
		// add option to hide descriptions
		this.showDescriptions=new GtkCheckButton({visible:true,label:'Show application descriptions',active:this.s.launcherShowDescription,'margin-bottom':12});
		page.attach(this.showDescriptions,0,4,2,1);
		this.showDescriptions.setSensitive(this.s.viewMode!==ViewMode.ViewAsIcons);
		this.showDescriptions.connect('toggled',()=>this.set('launcherShowDescription',this.showDescriptions.getActive(),true));
		// add item and category icon size selectors
		const sizes=iconSizeGetStrings();
		const sizeCombo=(label:string,row:number,value:number,changed:(size:number)=>void,marginBottom=0)=>{
			const combo=new GtkComboBoxText({visible:true,halign:'start',hexpand:false,'margin-bottom':marginBottom});
			// gtk_label_new_with_mnemonic and gtk_label_set_mnemonic_widget
			page.attach(new GtkLabel({visible:true,label,'use-underline':true,'mnemonic-widget':combo,halign:'start','margin-bottom':marginBottom}),0,row);
			for(const size of sizes)combo.appendText(size);
			combo.setProperty('active',value+1);
			page.attach(combo,1,row);
			combo.connect('changed',()=>changed(combo.getProperty<number>('active')-1));
		};
		sizeCombo('Application icon si_ze:',5,this.s.launcherIconSize,size=>this.set('launcherIconSize',size));
		sizeCombo('Categ_ory icon size:',6,this.s.categoryIconSize,size=>{
			this.set('categoryIconSize',size);
			const active=size!==-1&&!this.s.positionCategoriesHorizontal;
			this.showCategoryNames.setSensitive(active);
			if(!active)this.showCategoryNames.setActive(true);
		},12);
		// add options to change menu width and height
		const spin=(label:string,row:number,key:'menuWidth'|'menuHeight')=>{
			const button=new GtkSpinButton({visible:true,lower:10,upper:32767,step:1,value:this.s[key],halign:'start',hexpand:false});
			page.attach(new GtkLabel({visible:true,label,'use-underline':true,'mnemonic-widget':button,halign:'start'}),0,row);
			page.attach(button,1,row);
			button.connect('value-changed',()=>this.set(key,button.getValueAsInt()));
		};
		spin('Menu _width:',7,'menuWidth');
		spin('Menu _height:',8,'menuHeight');
		// add option to control background opacity; the page compositor always blends
		page.attach(new GtkLabel({visible:true,label:'Background opacity:',halign:'start'}),0,9);
		const opacity=new GtkScale({visible:true,orientation:'horizontal',min:0,max:100,step:1,value:this.s.menuOpacity,hexpand:true,'value-pos':'right',digits:0});
		page.attach(opacity,1,9);
		opacity.connect('value-changed',()=>this.set('menuOpacity',Math.trunc(opacity.getValue())));
		return page;
	}
	private initAppearanceTab():GtkWidget{
		const page=new GtkBox({visible:true,orientation:'vertical',spacing:18,'margin-start':12,'margin-end':12,'margin-top':12,'margin-bottom':12});
		// create menu section
		const menu=new GtkGrid({visible:true,'column-spacing':12,'row-spacing':6});
		page.packStart(makeAlignedFrame('Menu',menu),false,false);
		const check=(grid:GtkGrid,label:string,row:number,value:boolean,toggled:(active:boolean)=>void,left=0,width=2)=>{
			const button=new GtkCheckButton({visible:true,label:mnemonic(label),active:value});
			grid.attach(button,left,row,width,1);
			button.connect('toggled',()=>toggled(button.getActive()));
			return button;
		};
		const alternateLabel=()=>this.s.positionCategoriesHorizontal?'Position categories on bottom':'Position categories on left';
		check(menu,'Position categories _horizontally',0,this.s.positionCategoriesHorizontal,active=>{
			this.set('positionCategoriesHorizontal',active);
			const enabled=this.s.categoryIconSize!==-1&&!active;
			this.showCategoryNames.setSensitive(enabled);
			this.positionCategoriesAlternate.setProperty('label',alternateLabel());
		});
		this.positionCategoriesAlternate=check(menu,alternateLabel(),1,this.s.positionCategoriesAlternate,active=>this.set('positionCategoriesAlternate',active));
		check(menu,'Position pro_file on bottom',2,this.s.positionProfileAlternate,active=>this.set('positionProfileAlternate',active));
		check(menu,'Position _search entry on bottom',3,this.s.positionSearchAlternate,active=>this.set('positionSearchAlternate',active));
		check(menu,'Position commands next to search _entry',4,this.s.positionCommandsAlternate,active=>this.set('positionCommandsAlternate',active));
		// add profile shape selector
		menu.attach(new GtkLabel({visible:true,label:'Profile:',halign:'start'}),0,5);
		const shape=new GtkComboBoxText({visible:true,halign:'start',hexpand:true});
		for(const text of ['Round Picture','Square Picture','Hidden'])shape.appendText(text);
		shape.setProperty('active',this.s.profileShape);
		menu.attach(shape,1,5);
		shape.connect('changed',()=>this.set('profileShape',shape.getProperty<number>('active')));
		// create panel button section
		const panel=new GtkGrid({visible:true,'column-spacing':12,'row-spacing':6});
		page.packStart(makeAlignedFrame('Panel Button',panel),false,false);
		// add button style selector
		panel.attach(new GtkLabel({visible:true,label:'Display:',halign:'start'}),0,0);
		this.styleCombo=new GtkComboBoxText({visible:true,halign:'start',hexpand:false});
		for(const text of ['Icon','Title','Icon and title'])this.styleCombo.appendText(text);
		this.styleCombo.setProperty('active',this.buttonStyle-1);
		panel.attach(this.styleCombo,1,0);
		this.styleCombo.connect('changed',()=>{
			const active=this.styleCombo.getProperty<number>('active');
			this.setButtonStyle(active+1);
			this.buttonSingleRow.setSensitive(active===0);
		});
		// add title selector
		panel.attach(new GtkLabel({visible:true,label:'Title:',halign:'start'}),0,1);
		const title=new GtkEntry({visible:true,text:this.s.buttonTitle,hexpand:true});
		panel.attach(title,1,1);
		title.connect('changed',()=>{this.s.buttonTitle=title.getText();this.host.send('button-title',this.s.buttonTitle);});
		// add icon selector
		panel.attach(new GtkLabel({visible:true,label:'Icon:',halign:'start'}),0,2);
		const iconButton=new GtkButton({visible:true,halign:'start'});
		this.iconImage=new GtkImage({visible:true,'icon-name':this.s.buttonIconName,'pixel-size':48});
		iconButton.add(this.iconImage);
		panel.attach(iconButton,1,2);
		iconButton.connect('clicked',()=>this.chooseIcon());
		this.buttonSingleRow=check(panel,'Use a single _panel row',3,this.s.buttonSingleRow,active=>{
			this.set('buttonSingleRow',active);
			this.setButtonStyle(this.buttonStyle);
		},1,1);
		this.buttonSingleRow.setSensitive(this.styleCombo.getProperty<number>('active')===0);
		return page;
	}
	private initBehaviorTab():GtkWidget{
		const page=new GtkBox({visible:true,orientation:'vertical',spacing:18,'margin-start':12,'margin-end':12,'margin-top':12,'margin-bottom':12});
		// create default display section
		const display=new GtkBox({visible:true,orientation:'vertical',spacing:6});
		page.packStart(makeAlignedFrame('Default Category',display),false,false);
		this.displayFavorites=new GtkRadioButton({visible:true,label:'Favorites'});
		display.packStart(this.displayFavorites,true,true);
		this.displayRecent=new GtkRadioButton({visible:true,label:'Recently Used',group:this.displayFavorites});
		display.packStart(this.displayRecent,true,true);
		this.displayRecent.setSensitive(this.s.recentItemsMax!==0);
		const applications=new GtkRadioButton({visible:true,label:'All Applications',group:this.displayRecent});
		display.packStart(applications,true,true);
		if(this.s.defaultCategory===DefaultCategory.CategoryRecent)this.displayRecent.setActive(true);
		else if(this.s.defaultCategory===DefaultCategory.CategoryAll)applications.setActive(true);
		else this.displayFavorites.setActive(true);
		const category=(button:GtkRadioButton,value:number)=>button.connect('toggled',()=>{if(button.getActive())this.set('defaultCategory',value);});
		category(this.displayFavorites,DefaultCategory.CategoryFavorites);
		category(this.displayRecent,DefaultCategory.CategoryRecent);
		category(applications,DefaultCategory.CategoryAll);
		// create menu section
		const behavior=new GtkBox({visible:true,orientation:'vertical',spacing:6});
		page.packStart(makeAlignedFrame('Menu',behavior),false,false);
		const check=(box:GtkBox,label:string,value:boolean,key:string,reload=false)=>{
			const button=new GtkCheckButton({visible:true,label:mnemonic(label),active:value});
			box.packStart(button,true,true);
			button.connect('toggled',()=>this.set(key,button.getActive(),reload));
			return button;
		};
		check(behavior,'Switch categories by _hovering',this.s.categoryHoverActivate,'categoryHoverActivate');
		check(behavior,'Stay _visible when focus is lost',this.s.stayOnFocusOut,'stayOnFocusOut');
		check(behavior,'Sort ca_tegories',this.s.sortCategories,'sortCategories',true);
		// create recently used section
		const recent=new GtkGrid({visible:true,'column-spacing':12,'row-spacing':6});
		page.packStart(makeAlignedFrame('Recently Used',recent),false,false);
		recent.attach(new GtkLabel({visible:true,label:'Amount of items:',halign:'start'}),0,0);
		const max=new GtkSpinButton({visible:true,lower:0,upper:100,step:1,value:this.s.recentItemsMax});
		recent.attach(max,1,0);
		max.connect('value-changed',()=>{
			this.set('recentItemsMax',max.getValueAsInt());
			const active=this.s.recentItemsMax!==0;
			this.displayRecent.setSensitive(active);
			if(!active&&this.displayRecent.getActive())this.displayFavorites.setActive(true);
		});
		const favorites=new GtkCheckButton({visible:true,label:'Include favorites',active:this.s.favoritesInRecent});
		recent.attach(favorites,0,1,2,1);
		favorites.connect('toggled',()=>this.set('favoritesInRecent',favorites.getActive()));
		// create command buttons section
		const commands=new GtkBox({visible:true,orientation:'vertical',spacing:6});
		page.packStart(makeAlignedFrame('Session Commands',commands),false,false);
		check(commands,'Show c_onfirmation dialog',this.s.confirmSessionCommand,'confirmSessionCommand');
		return page;
	}
	private initCommandsTab():GtkWidget{
		const page=new GtkBox({visible:true,orientation:'vertical',spacing:6,'margin-start':12,'margin-end':12,'margin-top':12,'margin-bottom':12});
		this.host.state().commands.forEach((command,index)=>page.packStart(new CommandEdit(this.host,index,command.text,command.shown,command.command),false,false));
		return page;
	}
	private initSearchActionsTab():GtkWidget{
		const page=new GtkGrid({visible:true,'column-spacing':6,'row-spacing':6,'margin-start':12,'margin-end':12,'margin-top':12,'margin-bottom':12});
		// create model and view
		for(const action of this.searchActions)this.actionsModel.append([action.name,action.pattern]);
		this.actionsView=new GtkTreeView({visible:true,model:this.actionsModel,'selection-mode':'browse'});
		this.actionsView.appendColumn(new GtkTreeViewColumn({title:'Name',textColumn:0}));
		this.actionsView.appendColumn(new GtkTreeViewColumn({title:'Pattern',textColumn:1}));
		this.actionsView.connect('cursor-changed',()=>this.loadSelectedAction());
		const scrolled=new GtkScrolledWindow({visible:true,'hscrollbar-policy':'never','vscrollbar-policy':'automatic','shadow-type':'etched-in',hexpand:true,vexpand:true});
		scrolled.add(this.actionsView);
		page.attach(scrolled,0,0);
		// create buttons
		const add=new GtkButton({visible:true,'tooltip-text':'Add action'});
		add.add(new GtkImage({visible:true,'icon-name':'list-add','pixel-size':16}));
		add.connect('clicked',()=>this.addAction());
		this.actionRemove=new GtkButton({visible:true,'tooltip-text':'Remove selected action'});
		this.actionRemove.add(new GtkImage({visible:true,'icon-name':'list-remove','pixel-size':16}));
		this.actionRemove.connect('clicked',()=>this.removeAction());
		const box=new GtkBox({visible:true,orientation:'vertical',spacing:6,halign:'start'});
		box.packStart(add,false,false);
		box.packStart(this.actionRemove,false,false);
		page.attach(box,1,0);
		// create details section
		const details=new GtkGrid({visible:true,'column-spacing':12,'row-spacing':6});
		page.attach(makeAlignedFrame('Details',details),0,1,2,1);
		const field=(label:string,row:number,changed:(index:number,text:string)=>void)=>{
			const entry=new GtkEntry({visible:true,hexpand:true});
			details.attach(new GtkLabel({visible:true,label,'use-underline':true,'mnemonic-widget':entry,halign:'start'}),0,row);
			details.attach(entry,1,row);
			entry.connect('changed',()=>{
				const index=this.selectedAction();
				if(index>=0&&!this.loadingAction)changed(index,entry.getText());
			});
			return entry;
		};
		this.actionName=field('Nam_e:',0,(index,text)=>{
			this.searchActions[index].name=text;
			this.host.send('search-action-set',{index,field:'name',value:text});
			const iter=this.actionsModel.getRows()[index];
			if(iter)this.actionsModel.set(iter,0,text);
		});
		this.actionPattern=field('_Pattern:',1,(index,text)=>{
			this.searchActions[index].pattern=text;
			this.host.send('search-action-set',{index,field:'pattern',value:text});
			const iter=this.actionsModel.getRows()[index];
			if(iter)this.actionsModel.set(iter,1,text);
		});
		this.actionCommand=field('C_ommand:',2,(index,text)=>{
			this.searchActions[index].command=text;
			this.host.send('search-action-set',{index,field:'command',value:text});
		});
		this.actionRegex=new GtkCheckButton({visible:true,label:'Regular expression'});
		details.attach(this.actionRegex,1,3);
		this.actionRegex.connect('toggled',()=>{
			const index=this.selectedAction();
			if(index<0||this.loadingAction)return;
			this.searchActions[index].regex=this.actionRegex.getActive();
			this.host.send('search-action-set',{index,field:'regex',value:this.searchActions[index].regex});
		});
		// select first action
		if(this.searchActions.length){this.actionsView.setCursor([0]);this.loadSelectedAction();}
		else for(const widget of [this.actionRemove,this.actionName,this.actionPattern,this.actionCommand,this.actionRegex])widget.setSensitive(false);
		return page;
	}
	// the "cursor-changed" handler
	private loadSelectedAction():void{
		const index=this.selectedAction();
		const action=this.searchActions[index];
		if(!action)return;
		this.loadingAction=true;
		this.actionName.setText(action.name);
		this.actionPattern.setText(action.pattern);
		this.actionCommand.setText(action.command);
		this.actionRegex.setActive(action.regex);
		this.loadingAction=false;
	}
}

// command-edit.cpp: shown toggle, command entry and browse button
export class CommandEdit extends GtkBox {
	constructor(host:SettingsDialogHost,index:number,text:string,shown:boolean,command:string){
		super({visible:true,orientation:'horizontal',spacing:6});
		// add toggle to hide and disable command
		const toggle=new GtkCheckButton({visible:true,label:mnemonic(text),active:shown,'width-request':160});
		this.packStart(toggle,false,false);
		// add entry to set command
		const entry=new GtkEntry({visible:true,text:command,sensitive:shown});
		this.packStart(entry,true,true);
		entry.connect('changed',()=>host.send('command-set',{index,command:entry.getText()}));
		// add browse button
		const browse=new GtkButton({visible:true,'tooltip-text':'Browse the file system to choose a custom command.',sensitive:shown&&host.chooseFile!==undefined});
		browse.add(new GtkImage({visible:true,'icon-name':'document-open','pixel-size':16}));
		this.packStart(browse,false,false);
		toggle.connect('toggled',()=>{
			const active=toggle.getActive();
			host.send('command-shown',{index,shown:active});
			entry.setSensitive(active);
			browse.setSensitive(active&&host.chooseFile!==undefined);
		});
		// "Select Command" in BINDIR with the current command selected. A
		// relative command is looked up as g_find_program_in_path would on
		// vibeOS, where every program is in /usr/bin (BINDIR).
		browse.connect('clicked',()=>{
			const current=entry.getText();
			const filename=current?(current.startsWith('/')?current:'/usr/bin/'+current):null;
			host.chooseFile?.('Select Command','/usr/bin',filename,chosen=>entry.setText(chosen));
		});
	}
}
