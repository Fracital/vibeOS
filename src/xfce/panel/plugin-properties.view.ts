// xfce4-panel e801d6e2, separator-dialog.glade, showdesktop-dialog.glade.
// Each dialog binds directly to its plugin's xfconf properties via the worker.
import { GtkBox, GtkCheckButton, GtkComboBoxText, GtkDialog, GtkFrame, GtkLabel, GtkSpinButton, GtkEntry, GtkSwitch, GtkNotebook, GtkRadioButton, GtkFileChooserButton, type GtkWidget } from '../../vgtk/index.ts';
import type { ConfiguredPlugin } from './panel-application.ts';
import { propertySpec, type PropertyValue } from './plugin-properties.ts';
import { panelUtilsPopulateOutputList, type OutputMonitor, type PrefsComboBox, type PrefsListStore } from './panel-preferences-dialog.ts';
import { GtkRevealer, GtkButton } from '../../vgtk/index.ts';
import { ActionsItemsView } from './plugins/actions/actions.view.ts';
import { actionsPluginDefaultArray } from './plugins/actions/actions-entries.ts';
import { panelIconChooserRun, panelImageFromSource, DIALOG_ICON_SIZE } from './icon-chooser.view.ts';

export const pluginTitles: Record<string, string> = {
	applicationsmenu: 'Applications Menu', tasklist: 'Window Buttons', separator: 'Separator',
	pager: 'Workspace Switcher', systray: 'Status Tray Items', clock: 'Clock',
	actions: 'Action Buttons', showdesktop: 'Show Desktop', launcher: 'Launcher', directorymenu: 'Directory Menu',
	windowmenu: 'Window Menu', whiskermenu: 'Whisker Menu', docklike: 'Docklike Taskbar',
};

export const pluginIcons: Record<string, string> = {
	applicationsmenu: 'org.xfce.panel.applicationsmenu', tasklist: 'org.xfce.panel.tasklist', separator: 'org.xfce.panel.separator',
	pager: 'org.xfce.panel.pager', systray: 'org.xfce.panel.statustray', clock: 'org.xfce.panel.clock',
	actions: 'org.xfce.panel.actions', showdesktop: 'org.xfce.panel.showdesktop', launcher: 'org.xfce.panel.launcher', directorymenu: 'org.xfce.panel.directorymenu',
	windowmenu: 'org.xfce.panel.windowmenu', whiskermenu: 'org.xfce.panel.whiskermenu', docklike: 'org.xfce.panel',
};

export class PluginPropertiesView extends GtkDialog {
	private updating = false;
	private readonly bindings = new Map<string, {set(value: PropertyValue): void}>();
	private boundProperties: ConfiguredPlugin['properties'];
	private separatorSize?: GtkSpinButton;
	private pagerRows?: GtkSpinButton;
	private tasklistMonitors?: GtkComboBoxText;
	private tasklistPopulating=false;
	private readonly dependencies: (()=>void)[]=[];
	private readonly modeControls: {widget:GtkWidget;modes:number[]}[]=[];
	private values = new Map<string,PropertyValue>();
	private editMenuButton?: GtkButton;
	private editMenu?: ()=>void;
	// the worker's g_find_program_in_path (menu_editor) result and its spawn
	setMenuEditor(found:boolean,edit:()=>void):void{
		this.editMenu=edit;
		this.editMenuButton?.setProperty('no-show-all',!found);
		this.editMenuButton?.setVisible(found);
	}
	constructor(readonly plugin: ConfiguredPlugin, private readonly changed: (key: string, value: PropertyValue) => void, help: () => void, private readonly chooseFile?:(key:string,initial:string,folder:boolean)=>void, private readonly presentChild?:(dialog:GtkDialog)=>void) {
		super({
			title: pluginTitles[plugin.name ?? ''] ?? plugin.name,
			'icon-name': pluginIcons[plugin.name ?? ''] ?? 'org.xfce.panel',
			resizable: false,
			visible: true,
		});
		this.boundProperties = plugin.properties;
		const content = this.getContentArea();
		content.setProperty('spacing', 6);
		Object.assign(content.element.style, { padding: '8px 10px 6px 10px', minWidth: '0', minHeight: '0', overflowY: 'auto', overflowX: 'hidden' });
		this.getActionArea().element.style.padding = '6px 12px 12px 12px';
		if (plugin.name === 'separator') {
			const box = this.frame('Appearance');
			this.combo(box, 'Style:', 'style', ['Transparent', 'Separator', 'Handle', 'Dots']);
			this.check(box, 'Expand', 'expand');
			this.separatorSize = this.spin(box, 'Size:', 'size', 1, 0xffffffff);
		} else if (plugin.name === 'showdesktop') {
			const box = this.frame('Behavior');
			this.check(box, 'Show on mouse hover', 'show-on-hover');
			this.check(box, 'Show tooltip', 'show-tooltip');
		} else if(plugin.name==='pager'){
			const box=this.frame('Appearance');
			const appearance=new GtkComboBoxText({visible:true,active:0,sensitive:false});
			appearance.appendText('Buttons');appearance.appendText('Miniature View');this.row(box,'Appearance:',appearance);
			this.pagerRows=this.spin(box,'Number of rows:','rows',1,50);
			this.toggle(box,'Show workspace number','numbering');
			this.toggle(box,'Switch workspaces using the mouse wheel','workspace-scrolling');
			const wrap=this.toggle(box,'Wrap around workspaces','wrap-workspaces');
			this.dependencies.push(()=>wrap.setSensitive(this.values.get('workspace-scrolling')!==false));
		} else if(plugin.name==='windowmenu'){
			// windowmenu-dialog.glade; off X11 the workspace-names check and
			// the Filtering frame (all-workspaces) are hidden (windowmenu.c:655)
			const box=this.frame('Appearance');
			this.combo(box,'Button layout:','style',['Icon','Arrow','Text']);
			this.check(box,'Show workspace actions','workspace-actions');
			this.check(box,'Enable urgency notification','urgentcy-notification');
		} else if(plugin.name==='tasklist'){
			const appearance=this.frame('Appearance');
			this.check(appearance,'Show button labels','show-labels');
			this.check(appearance,'Show flat buttons','flat-buttons');
			this.check(appearance,'Show handle','show-handle');
			this.check(appearance,'Show tooltips','show-tooltips');
			this.combo(appearance,'Sorting order:','sort-order',['Timestamp','Group title and timestamp','Window title','Group title and window title','None, allow drag-and-drop']);
			const behavior=this.frame('Behaviour');
			this.combo(behavior,'Middle click action:','middle-click',['Nothing','Close Window','Minimize Window','New Instance']);
			this.check(behavior,'Group windows by application','grouping');
			this.check(behavior,'Switch windows using the mouse wheel','window-scrolling');
			// include-all-workspaces, switch-workspace-on-unminimize and
			// show-wireframes are hidden off X11 (tasklist.c:271)
			const filtering=this.frame('Filtering');
			const monitors=new GtkComboBoxText({visible:true});
			this.tasklistMonitors=monitors;
			this.row(filtering,'Show windows from:',monitors);
			this.setTasklistMonitors([{connector:null}]);
			// xfce_tasklist_monitors_to_include_changed, connected after the rows are filled
			monitors.connect('changed',()=>{
				const name=monitors.getProperty<string|undefined>('active-id');
				if(!this.tasklistPopulating&&name!==undefined)this.change('monitors-to-include',name);
			});
			this.check(filtering,'Show only minimized windows','show-only-minimized');
		} else if(plugin.name==='directorymenu'){
			const appearance=this.frame('Appearance');
			this.file(appearance,'Base Directory:','base-directory',true);
			this.iconButton(appearance,'Icon:','icon-name');
			const menu=this.frame('Menu');
			this.check(menu,'Show "Open Folder"','open-folder');
			this.check(menu,'Show "Open in Terminal"','open-in-terminal');
			this.check(menu,'Show "New Folder"','new-folder');
			this.check(menu,'Show "New Text Document"','new-document');
			const sorting=this.frame('Sorting');
			this.combo(sorting,'Sort by:','sort-mode',['Name','Modification Date']);
			this.check(sorting,'Reverse sort order','sort-reversed');
			const filtering=this.frame('Filtering');
			this.check(filtering,'Show hidden files','hidden-files');
			this.entry(filtering,'File Pattern:','file-pattern');
		} else if(plugin.name==='applicationsmenu'){
			const appearance=this.frame('Appearance');
			this.iconButton(appearance,'Icon:','button-icon');
			this.entry(appearance,'Button title:','button-title');
			this.check(appearance,'Show button title','show-button-title');
			this.check(appearance,'Show button on one line','small');
			this.check(appearance,'Show generic application names','show-generic-names');
			this.check(appearance,'Show icons in menu','show-menu-icons');
			this.check(appearance,'Show application description in tooltip','show-tooltips');
			const menu=this.frame('Menu File');
			const def=new GtkRadioButton({label:'Use the default menu',visible:true});
			const custom=new GtkRadioButton({label:'Use custom menu file:',group:def,visible:true});
			// applications_menu_plugin_configure_plugin: "edit-menu-button" shows
			// only when menu-editor is in PATH, sensitive with the default menu
			const defaultRow=new GtkBox({orientation:'horizontal',spacing:12,visible:true});
			defaultRow.packStart(def,true,true);
			this.editMenuButton=new GtkButton({label:'Edit Menu',visible:false,'no-show-all':true});
			defaultRow.packEnd(this.editMenuButton,false,false);
			this.editMenuButton.connect('clicked',()=>this.editMenu?.());
			this.dependencies.push(()=>this.editMenuButton?.setSensitive(this.values.get('custom-menu')!==true));
			menu.add(defaultRow);menu.add(custom);
			this.bindings.set('custom-menu',{set:v=>custom.setActive(Boolean(v))});
			custom.connect('toggled',()=>this.change('custom-menu',custom.getActive()));
			const file=this.file(menu,'Menu File:','custom-menu-file',false);
			this.dependencies.push(()=>file.setSensitive(this.values.get('custom-menu')===true));
		} else if(plugin.name==='actions'){
			const general=this.frame('General');
			this.combo(general,'Appearance:','appearance',['Action Buttons','Session Menu']);
			// actions_plugin_configure_plugin: revealer-title follows appearance,
			// the custom title row is sensitive for BUTTON_TITLE_TYPE_CUSTOM only
			const revealer=new GtkRevealer({visible:true,'reveal-child':true});
			const titles=new GtkBox({orientation:'vertical',spacing:6,visible:true});
			revealer.add(titles);general.packStart(revealer,false,true);
			this.combo(titles,'Title:','button-title',['Full Name','Username','User ID','Custom']);
			const customRow=new GtkBox({orientation:'vertical',visible:true});titles.packStart(customRow,false,true);
			this.entry(customRow,'Custom title:','custom-title');
			const actionsBox=this.frame('Actions');
			const items=new ActionsItemsView(rows=>this.changed('items',JSON.stringify(rows.map(row=>({visible:row.visible,name:row.name})))));
			actionsBox.packStart(items,true,true);
			let shownItems='';
			this.dependencies.push(()=>{
				revealer.setRevealChild(this.values.get('appearance')!==0);
				customRow.setSensitive(this.values.get('button-title')===3);
				const configured=Array.isArray(this.boundProperties.items)?this.boundProperties.items.filter((v):v is string=>typeof v==='string'):actionsPluginDefaultArray();
				const key=JSON.stringify(configured);
				if(key!==shownItems){shownItems=key;items.setItems(configured);}
			});
			this.check(actionsBox,'Show confirmation dialog','ask-confirmation');
		} else if(plugin.name==='systray'){
			const icons=this.frame('Icons');
			const size=this.spin(icons,'Fixed icon size (pixels):','icon-size',0,64);
			const auto=new GtkSwitch({visible:true});
			this.row(icons,'Adjust size automatically',auto);
			auto.connect('state-set',(_,state)=>{this.change('icon-size',state?0:22);return false;});
			this.dependencies.push(()=>{const automatic=this.values.get('icon-size')===0;auto.setActive(automatic);size.setSensitive(!automatic);});
			const behavior=this.frame('Behavior');
			this.check(behavior,'Arrange items in a single row','single-row');
			this.check(behavior,'Hide items by default','hide-new-items');
			this.check(behavior,'Square items','square-icons');
			const features=this.frame('Features');
			this.check(features,'Menu is primary action','menu-is-primary');
			this.check(features,'Request symbolic icons','symbolic-icons');
		}
		// the launcher and clock dialogs are launcher-dialog.view.ts and clock-dialog.view.ts
		this.updateProperties(plugin.properties);
		this.addButton('Help', -11);
		this.addButton('Close', -7);
		this.setDefaultResponse(-7);
		this.connect('response', (_, response) => {
			if (response === -11) help();
			else this.destroy();
		});
	}
	private frame(title: string): GtkBox {
		const frame = new GtkFrame({label:title, 'shadow-type':'none', visible:true});
		const box = new GtkBox({orientation:'vertical', spacing:6, visible:true, 'margin-start':12, 'margin-top':6, 'margin-bottom':6});
		frame.add(box); this.getContentArea().packStart(frame, false, true);
		return box;
	}
	private row(box: GtkBox, title: string, control: GtkWidget): void {
		const row = new GtkBox({orientation:'horizontal', spacing:6, visible:true});
		row.packStart(new GtkLabel({label:title, xalign:0, visible:true}), true, true);
		row.packEnd(control, false, false);
		box.packStart(row, false, true);
	}
	private check(box: GtkBox, label: string, key: string): GtkCheckButton {
		const widget = new GtkCheckButton({label, visible:true});
		box.packStart(widget,false,true);
		this.bindings.set(key,{set: value => widget.setActive(Boolean(value))});
		widget.connect('toggled', () => this.change(key,widget.getActive()));
		return widget;
	}
	private combo(box: GtkBox, label: string, key: string, options: string[]): void {
		const widget = new GtkComboBoxText({visible:true});
		options.forEach((option, i) => widget.append(String(i),option));
		this.row(box,label,widget);
		this.bindings.set(key,{set:value => widget.setProperty('active',Number(value))});
		widget.connect('changed', () => this.change(key,widget.getProperty<number>('active')));
	}
	// xfce_tasklist_populate_output_list: "all monitors", "panel's monitor"
	// and, with more than one monitor, panel_utils_populate_output_list's
	// rows; the stored value's row is active, else the first
	setTasklistMonitors(monitors:readonly OutputMonitor[]):void{
		const combo=this.tasklistMonitors;
		if(!combo)return;
		const current=String(this.boundProperties['monitors-to-include']??'all');
		this.tasklistPopulating=true;
		try{
			combo.removeAll();
			const rows:[string,string][]=[['all','all monitors'],['panel-monitor','panel\'s monitor']];
			let selected=-1;
			if(current==='all')selected=0;
			else if(current==='panel-monitor')selected=1;
			if(monitors.length>1){
				const state={outputSelected:selected>=0,n:rows.length};
				const store={insertWithValues:(_n:number,values:unknown[])=>rows.push([String(values[0]),String(values[1])])-1};
				const box={setActive:(index:number)=>{selected=index;}};
				panelUtilsPopulateOutputList(store as unknown as PrefsListStore,box as unknown as PrefsComboBox,current,monitors,state);
			}
			for(const [name,title] of rows)combo.append(name,title);
			combo.setProperty('active',selected<0?0:selected);
		}finally{this.tasklistPopulating=false;}
	}
	// pager_plugin_configure_n_workspaces_changed, run by
	// pager_plugin_configure_plugin and on the workspace group's
	// workspace-added and workspace-removed: the rows adjustment upper is the
	// workspace count, and its value is clamped to it (written back to rows
	// through the bidirectional binding)
	pagerWorkspacesChanged(count: number): void {
		const rows=this.pagerRows;
		if(!rows)return;
		const value=Math.min(rows.getValue(),count);
		rows.getAdjustment().setProperty('upper',count);
		rows.setValue(value);
	}
	private spin(box: GtkBox, label: string, key: string, min: number, max: number): GtkSpinButton {
		const widget = new GtkSpinButton({visible:true,lower:min,upper:max,step:1,numeric:true});
		this.row(box,label,widget);
		this.bindings.set(key,{set:value => widget.setValue(Number(value))});
		widget.connect('value-changed', () => this.change(key,widget.getValueAsInt()));
		return widget;
	}
	// the "icon-button" of applicationsmenu-dialog.glade and
	// directorymenu-dialog.glade: a GtkImage at DIALOG_ICON_SIZE from
	// xfce_panel_set_image_from_source; clicked runs the plugin's
	// *_configure_plugin_icon_chooser, which replaces the image on ACCEPT
	private iconButton(box:GtkBox,label:string,key:string):GtkButton{
		const button=new GtkButton({visible:true});this.row(box,label,button);
		let icon:string|undefined;
		const show=(source:string)=>{icon=source;const old=button.getChild();if(old)button.remove(old);button.add(panelImageFromSource(source,DIALOG_ICON_SIZE));};
		this.bindings.set(key,{set:v=>{if(String(v)!==icon)show(String(v));}});
		button.connect('clicked',()=>{
			if(!this.presentChild)return;
			panelIconChooserRun(icon??'',this.presentChild,chosen=>{this.change(key,chosen);show(chosen);},Boolean(this.getProperty('modal')));
		});
		return button;
	}
	private entry(box:GtkBox,label:string,key:string):GtkEntry{
		const widget=new GtkEntry({visible:true});this.row(box,label,widget);
		this.bindings.set(key,{set:v=>widget.setText(String(v))});
		widget.connect('changed',()=>this.change(key,widget.getText()));return widget;
	}
	private toggle(box:GtkBox,label:string,key:string):GtkSwitch{
		const widget=new GtkSwitch({visible:true});this.row(box,label,widget);
		this.bindings.set(key,{set:v=>widget.setActive(Boolean(v))});
		widget.connect('state-set',(_,v)=>{this.change(key,Boolean(v));return false;});return widget;
	}
	private file(box:GtkBox,label:string,key:string,folder:boolean):GtkFileChooserButton{
		const widget=new GtkFileChooserButton({visible:true,action:folder?'select-folder':'open'});
		this.row(box,label,widget);
		this.bindings.set(key,{set:v=>{if(v)widget.setFilename(String(v));}});
		widget.connect('choose-file',()=>this.chooseFile?.(key,widget.getFilename()??'/',folder));
		return widget;
	}
	private updateDependencies():void{
		const before=this.updating;this.updating=true;
		try {
			this.separatorSize?.setSensitive(this.values.get('expand')!==true);
			for(const dep of this.dependencies)dep();
			for(const {widget,modes} of this.modeControls){const visible=modes.includes(Number(this.values.get('mode')));widget.setProperty('no-show-all',!visible);widget.setVisible(visible);}
		}finally{this.updating=before;}
	}
	private change(key: string, value: PropertyValue): void {
		if (this.updating) return;
		this.boundProperties={...this.boundProperties,[key]:value};
		this.values.set(key,value);this.updateDependencies();
		this.changed(key,value);
	}
	updateProperties(properties: ConfiguredPlugin['properties']): void {
		this.updating=true;
		try {
			this.boundProperties=properties;
			for(const [key,binding] of this.bindings) {
				const spec=propertySpec(this.plugin.name ?? '',key);
				const value=properties[key] ?? spec?.initial;
				if(typeof value==='boolean'||typeof value==='number'||typeof value==='string') {this.values.set(key,value);binding.set(value);}
			}
			this.updateDependencies();
		} finally { this.updating=false; }
	}
}
