// xfdesktop 4.21.1, settings/xfdesktop-settings-ui.glade and
// xfdesktop-settings-appearance-frame-ui.glade, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later.
// Candidate uses the real vgtk widgets and source object IDs. Color buttons
// and checkable tree columns remain toolkit blockers; they are not simulated.
import { GtkBox,GtkButton,GtkCheckButton,GtkComboBoxText,GtkSpinButton,GtkAdjustment,GtkFrame,GtkGrid,GtkLabel,GtkNotebook,GtkScrolledWindow,GtkIconView,GtkListStore,GtkTreeStore,GtkTreeView,GtkTreeViewColumn,GtkInfoBar,GtkFileChooserButton,GtkFileChooserDialog,GtkDialog,type GtkWidget,type WidgetProperties,type ViewContext,type ProgramMessage,type ViewProgram } from '../../vgtk';
import type { GuestFileEntry, XfconfValue } from '../../vgtk/platform';
import type { BackgroundSnapshot } from './xfdesktop-background-settings';
import type { SpecialIconRow } from './xfdesktop-file-icon-settings';
import { ShortcutsEditorView,type EditorSection } from './xfce-shortcuts-editor.view';

const visible={visible:true};
const strip=(text:string)=>text.replace(/_/g,'');
const margins=(n:number)=>({'margin-top':n,'margin-bottom':n,'margin-start':n,'margin-end':n});
export function createView(ctx:ViewContext):ViewProgram{
	const widgets=new Map<string,GtkWidget>();let applying=false;
	const register=<T extends GtkWidget>(id:string,w:T):T=>{widgets.set(id,w);w.setProperty('name',id);return w;};
	const root=new GtkBox({orientation:'vertical',spacing:2,...visible});
	Object.assign(root.element.style,{height:'100%',minWidth:'0',minHeight:'0',boxSizing:'border-box',overflow:'hidden'});ctx.root.append(root.element);
	const notebook=new GtkNotebook({...visible,...margins(6),hexpand:true,vexpand:true});
	root.packStart(notebook,true,true);
	// The notebook's content is constrained to the dialog rather than taking
	// the entire shortcut grid's natural height.
	Object.assign(notebook.element.style,{display:'flex',flexDirection:'column',minHeight:'0',minWidth:'0'});
	// The GTK notebook allocates its page stack below the tab strip. Its
	// scrolled children must not dictate the dialog's minimum content size.
	const stack=notebook.element.querySelector<HTMLElement>(':scope > .g-stack')!;
	Object.assign(stack.style,{flex:'1 1 0',minHeight:'0',minWidth:'0',gridTemplateRows:'minmax(0,1fr)',gridTemplateColumns:'minmax(0,1fr)'});
	const box=(orientation:'horizontal'|'vertical',spacing=0,props:WidgetProperties={})=>new GtkBox({orientation,spacing,...visible,...props});
	const page=(spacing:number)=>{const p=box('vertical',spacing,margins(12));Object.assign(p.element.style,{minHeight:'0',minWidth:'0'});return p;};
	const check=(id:string,label:string,active=false,props:WidgetProperties={})=>{
		const w=register(id,new GtkCheckButton({label:strip(label),active,...visible,...props}));
		w.connect('toggled',()=>{if(!applying)ctx.send('setting',{widget:id,property:'active',value:w.getActive()});});return w;
	};
	const combo=(id:string,items:string[],active=0,props:WidgetProperties={})=>{
		const w=register(id,new GtkComboBoxText({active,...visible,...props}));for(const item of items)w.appendText(item);
		w.connect('changed',()=>{if(!applying)ctx.send('setting',{widget:id,property:'active',value:w.getProperty<number>('active')});});return w;
	};
	const spin=(id:string,lower:number,upper:number,step:number,value:number,pageIncrement:number)=>{
		const adjustment=new GtkAdjustment({lower,upper,value,'step-increment':step,'page-increment':pageIncrement});
		const w=register(id,new GtkSpinButton({adjustment,...visible,halign:'start',numeric:true}));
		// GtkSpinButton requests space for the largest adjustment value, not
		// the browser input's default 20 characters.
		w.input.size=Math.max(3,String(upper).length);w.input.style.flex='0 1 auto';w.input.style.width=Math.max(3,String(upper).length)+'ch';
		w.connect('value-changed',()=>{if(!applying)ctx.send('setting',{widget:id,property:'value',value:w.getValue()});});return w;
	};
	const label=(text:string,props:WidgetProperties={})=>new GtkLabel({label:strip(text),xalign:0,...visible,...props});
	const frame=(title:string,content:GtkWidget,id?:string)=>{
		const f=new GtkFrame({label:title,'shadow-type':'none',...visible});f.add(content);Object.assign(f.element.style,{border:'0',padding:'0',margin:'0',minWidth:'0',minHeight:'0'});
		const legend=f.element.querySelector<HTMLElement>('legend');if(legend)legend.style.fontWeight='bold';if(id)register(id,f);return f;
	};
	const addChecks=(parent:GtkBox,list:[string,string,boolean?,number?][])=>{
		for(const [id,text,value,indent] of list)parent.packStart(check(id,text,value,indent?{'margin-start':indent}:{}),false,true);
	};
	const missingColor=(id:string)=>register(id,new GtkButton({label:'',...visible,sensitive:false,'width-request':34,'height-request':20,'tooltip-text':'GtkColorButton not yet implemented in vgtk'}));
	const dialog=(title:string,text:string,buttons:[string,number][],cb:(response:number)=>void)=>{
		if(!ctx.mountTransient)return;
		const d=new GtkDialog({title,modal:true,...visible,'default-width':380});
		d.getContentArea().packStart(label(text,{wrap:true,...margins(12)}),true,true);
		for(const [name,id] of buttons)d.addButton(name,id);
		const unmount=ctx.mountTransient(d);let closed=false;
		d.connect('response',(_d,id:number)=>{if(closed)return;closed=true;unmount();d.destroy();cb(id);});
	};
	// Background page, in appearance-frame Glade order.
	const background=page(6);
	const info=register('infobar_header',new GtkInfoBar({visible:false}));
	const infoLabel=register('infobar_label',label(''));info.getContentArea().add(infoLabel);background.packStart(info);
	const header=register('label_header',label('Wallpaper for my desktop'));background.packStart(header);
	const wallpapers=new GtkListStore();
	const iconview=register('iconview_imagelist',new GtkIconView({...visible,model:wallpapers,'text-column':-1,'pixbuf-column':0,'tooltip-column':2,'selection-mode':'browse','item-width':164,'column-spacing':1,'row-spacing':1,'item-padding':10,margin:2}));
	const scroll=new GtkScrolledWindow({...visible,hexpand:true,vexpand:true,'shadow-type':'etched-in'});
	scroll.add(iconview);background.packStart(scroll,true,true);scroll.element.style.minHeight='0';
	iconview.connect('selection-changed',()=>{if(applying)return;const path=iconview.getSelectedPaths()[0];const iter=path&&wallpapers.getIter(path);if(iter)ctx.send('image',String(wallpapers.get(iter,1)));});
	const grid=new GtkGrid({...visible,'row-spacing':6,'column-spacing':12});
	const folder=register('btn_folder',new GtkFileChooserButton({...visible,action:'select-folder',title:'Select a Directory','tooltip-text':'Choose the folder to select wallpapers from.',hexpand:true}));
	let chooser:GtkFileChooserDialog|undefined;let releaseChooser:(()=>void)|undefined;
	folder.connect('choose-file',()=>{
		if(chooser||!ctx.mountTransient)return;
		const d=new GtkFileChooserDialog({title:'Select a Directory',action:'select-folder',...visible,'default-width':600,'default-height':400});
		chooser=d;releaseChooser=ctx.mountTransient(d);
		d.connect('folder-requested',(_w,path:string,generation:number)=>ctx.send('folder-list',{path,generation}));
		d.connect('response',(_w,id:number)=>{
			if(id===-3&&d.getFilename())ctx.send('folder',d.getFilename());
			chooser=undefined;releaseChooser?.();releaseChooser=undefined;d.destroy();
		});
		d.requestFolder(folder.getFilename()??'/usr/share/backgrounds/xfce');
	});
	const apply=register('btn_folder_apply',new GtkButton({label:'Apply',visible:false}));apply.connect('clicked',()=>ctx.send('folder-apply'));
	const style=combo('combo_style',['None','Centered','Tiled','Stretched','Scaled','Zoomed','Spanning Screens'],5);
	grid.attach(label('Folder:'),0,0);grid.attach(folder,1,0);grid.attach(apply,2,0,2);
	grid.attach(label('Style:'),5,0);grid.attach(style,6,0);
	grid.attach(label('Color:'),0,1);grid.attach(combo('combo_colors',['Solid color','Horizontal gradient','Vertical gradient','Transparent']),1,1);
	grid.attach(missingColor('color1_btn'),2,1);grid.attach(missingColor('color2_btn'),3,1);
	grid.attach(check('chk_apply_to_all','Apply to all workspaces',true),6,1);background.packStart(grid);
	const cycle=box('horizontal',12);
	cycle.packStart(check('chk_cycle_backdrop','Change the background '));
	cycle.packStart(combo('combo_cycle_backdrop_period',['in seconds:','in minutes:','in hours:','at start up','every hour','every day','chronologically'],1));
	cycle.packStart(spin('spin_backdrop_time',1,65535,1,10,10));cycle.packStart(check('chk_random_backdrop_order','Random Order'));background.packStart(cycle);
	notebook.appendPage(background,'Background');
	// Menus page. Hidden unbound legacy mouse button/modifier controls in
	// Glade are intentionally not mapped, as in the WASM reference.
	const menus=page(12);
	const desktopMenu=box('vertical',6,{'margin-start':12,'margin-top':6});
	desktopMenu.packStart(check('chk_show_desktop_menu','Include applications menu on desktop right click',true));
	const menuOptions=register('box_menu_subopts',box('vertical',6,{'margin-start':12}));
	menuOptions.packStart(check('chk_menu_show_app_icons','Show application icons in menu',true));desktopMenu.packStart(menuOptions);
	menus.packStart(frame('Desktop Menu',desktopMenu));
	const winMenu=box('vertical',6,{'margin-start':12,'margin-top':6});
	winMenu.packStart(check('chk_show_winlist_menu','Show window list menu on desktop middle click',true));
	const winOptions=register('box_winlist_subopts',box('vertical',6,{'margin-start':12}));
	addChecks(winOptions,[['chk_winlist_show_app_icons','Show application icons in menu',true],['chk_show_all_workspaces','List windows on all workspaces',true],['chk_show_winlist_ws_names','Show workspace names in list',true]]);
	const namesOptions=register('box_winlist_names_subopts',box('vertical',0,{'margin-start':12}));
	namesOptions.packStart(check('chk_show_winlist_ws_submenus','Use submenus for the windows in each workspace'));winOptions.packStart(namesOptions);
	addChecks(winOptions,[['chk_show_winlist_sticky_once','Show sticky windows only in active workspace'],['chk_show_urgent_windows_section','Show a section listing all urgent windows on other workspaces'],['chk_show_add_remove_workspaces','Show add and remove workspace options in list',true]]);
	winMenu.packStart(winOptions);menus.packStart(frame('Window List Menu',winMenu));notebook.appendPage(menus,'Menus');
	// Desktop icons.
	const icons=page(8);const typeRow=box('horizontal',6);typeRow.packStart(label('Icon type:'));typeRow.packStart(combo('combo_icons',['None','Minimized application icons','File/launcher icons'],2));icons.packStart(typeRow);
	const appearance=new GtkGrid({...visible,'margin-start':12,'margin-top':6,'row-spacing':6,'column-spacing':12});
	appearance.attach(label('Icon size:'),0,0);appearance.attach(spin('spin_icon_size',16,192,2,48,10),1,0);
	appearance.attach(check('chk_custom_font_size','Font size:'),0,1);appearance.attach(spin('spin_font_size',2,144,1,12,10),1,1);
	appearance.attach(check('chk_custom_font_color','Font color:'),0,2);appearance.attach(missingColor('btn_custom_font_color'),1,2);
	appearance.attach(check('chk_custom_label_bg_color','Label background color:'),0,3);appearance.attach(missingColor('btn_custom_label_bg_color'),1,3);
	appearance.attach(check('chk_show_tooltips','Show icon tooltips. Size:',true),0,4);appearance.attach(spin('spin_tooltip_size',0,256,4,64,8),1,4);
	icons.packStart(frame('Appearance',appearance,'box_icons_appearance_settings'));
	const behavior=box('vertical',6,{'margin-start':12,'margin-top':6});
	const orient=box('horizontal',6);orient.packStart(label('Placement direction:'));orient.packStart(combo('combo_orientation',['Top Left Vertical','Top Left Horizontal','Top Right Vertical','Top Right Horizontal','Bottom Left Vertical','Bottom Left Horizontal','Bottom Right Vertical','Bottom Right Horizontal']));behavior.packStart(orient);
	addChecks(behavior,[['primary','Show icons only on primary display'],['chk_single_click','Single click to activate items'],['chk_single_click_underline','Underline text on hover',false,12],['chk_confirm_icon_sorting','Show confirmation dialog before arranging icons',true]]);
	icons.packStart(frame('Behavior',behavior,'box_icons_behavior_settings'));notebook.appendPage(icons,'Desktop Icons');
	// File/Launcher icons. GtkTreeView composite icon/text rendering is
	// available; GtkCellRendererToggle sensitivity is not yet implemented.
	const files=page(12);
	const disabled=register('infobar_file_launcher_icons_disabled',new GtkInfoBar({visible:false}));
	disabled.getContentArea().add(label('File/Launcher icons are not enabled. You can enable them from the "Desktop Icons" tab.',{wrap:true}));files.packStart(disabled);
	const fileContent=register('tab_file_launcher_icons_content',box('vertical',18));fileContent.element.style.minHeight='0';
	const general=box('vertical',6,{'margin-start':12,'margin-top':6});
	addChecks(general,[['chk_show_hidden_files','Show hidden files on the desktop'],['chk_show_thumbnails','Show thumbnails',true],['chk_show_delete_option','Show "Delete" option in file context menu',true],['chk_sort_folders_before_files','Arrange folders before files',true]]);
	fileContent.packStart(frame('General',general));
	const emblems=box('vertical',6,{'margin-start':12,'margin-top':6});
	addChecks(emblems,[['chk_show_emblems','Show emblems on file icons',true],['chk_show_user_assigned_emblem','Show user-assigned emblems',true,12],['chk_show_symlink_emblem','Show symlink emblem',true,12],['chk_show_readonly_emblem','Show read-only emblem',true,12],['chk_show_unreadable_emblem','Show unreadable emblem',true,12]]);
	fileContent.packStart(frame('Emblems',emblems));
	const tree=new GtkTreeStore(),treeView=register('treeview_default_icons',new GtkTreeView({model:tree,...visible,'headers-visible':false}));
	treeView.appendColumn(new GtkTreeViewColumn({textColumn:1,iconColumn:0,iconSize:16,spacing:6,expand:true}));
	const treeScroll=new GtkScrolledWindow({...visible,'margin-start':12,'margin-top':6,'shadow-type':'etched-in',vexpand:true});treeScroll.add(treeView);
	const treeFrame=frame('Default Icons',treeScroll);Object.assign(treeFrame.element.style,{display:'flex',flexDirection:'column'});treeScroll.element.style.flex='1 1 0';fileContent.packStart(treeFrame,true,true);files.packStart(fileContent,true,true);notebook.appendPage(files,'File/Launcher Icons');
	const shortcuts=new ShortcutsEditorView(ctx);
	const keyboard=page(12);keyboard.packStart(shortcuts.root,true,true);keyboard.element.style.minHeight='0';notebook.appendPage(keyboard,'Keyboard Shortcuts');
	const actions=box('horizontal',6,margins(2));const help=new GtkButton({label:'Help',...visible});help.connect('clicked',()=>ctx.send('help'));
	const close=new GtkButton({label:'Close',...visible});close.connect('clicked',()=>ctx.requestClose());actions.packStart(help);actions.packEnd(close);root.packEnd(actions);
	function updateBackground(s:BackgroundSnapshot){
		folder.setFilename(s.folder||'/usr/share/backgrounds/xfce');
		header.setText(s.label);info.setVisible(!!s.infobar);infoLabel.setText(s.infobar??'');
		for(const [i,option] of Array.from(style.select.options).entries())option.disabled=!s.styles[i];
		wallpapers.clear();
		for(const row of s.rows)wallpapers.append([row.url??'',row.filename,row.tooltip]);
		const index=s.rows.findIndex(row=>row.filename===s.selected);
		if(index>=0)iconview.selectPath([index]);
	}
	return {
		receive(message:ProgramMessage){
			applying=true;
			try{
				switch(message.type){
					case 'setting':{
						const {widget,property,value}=message.payload as {widget:string;property:string;value:XfconfValue};
						const w=widgets.get(widget);if(w){
							if(w instanceof GtkSpinButton&&property==='value')w.setValue(Number(value));
							else if(w instanceof GtkCheckButton&&property==='active')w.setActive(Boolean(value));
							else if(property==='rgba'&&w instanceof GtkButton)w.setProperty('rgba',value);
							else if(property==='sensitive'&&widget.startsWith('color')&&w instanceof GtkButton)w.setSensitive(false);
							else if(property==='sensitive'&&widget.startsWith('btn_custom')&&w instanceof GtkButton)w.setSensitive(false);
							else w.setProperty(property,value);
						}break;
					}
					case 'background':updateBackground(message.payload as unknown as BackgroundSnapshot);break;
					case 'folder-list':{const {path,generation,entries}=message.payload as unknown as {path:string;generation:number;entries:GuestFileEntry[]};chooser?.setDirectory(path,entries,generation);break;}
					case 'special-icons':{
						tree.clear();for(const row of message.payload as unknown as SpecialIconRow[]){const iter=tree.append([row.iconUrl??'',row.name,row.enabled,row.sensitive]);for(const child of row.children)tree.append([child.iconUrl??'',child.name,child.enabled,child.sensitive],iter);}
						treeView.expandAll();break;
					}
					case 'shortcuts':{const {sections,icons}=message.payload as unknown as {sections:EditorSection[];icons:Record<string,string>};shortcuts.xfce_shortcuts_editor_create_contents(sections,icons);break;}
					case 'shortcut-result':{const {path,conflict}=message.payload as {path:string;conflict?:string};shortcuts.result(path,conflict);break;}
					case 'arrange-confirm':dialog('Arrange icons',String(message.payload),[['Cancel',-6],['Arrange icons',-5]],id=>{if(id===-5)ctx.send('arrange');});break;
					case 'error':dialog('Desktop Settings',String(message.payload),[['Close',-7]],()=>{});break;
				}
			}finally{applying=false;}
		},
		dispose(){releaseChooser?.();chooser?.destroy();shortcuts.dispose();root.destroy();},
	};
}
