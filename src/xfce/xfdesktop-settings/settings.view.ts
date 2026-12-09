// xfdesktop 4.21.1, settings/xfdesktop-settings-ui.glade and
// xfdesktop-settings-appearance-frame-ui.glade, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later.
// The widgets of both glade files with their object IDs. Mnemonics are
// shown without the underscore until S1's use-underline support lands.
import { GtkBox,GtkButton,GtkCheckButton,GtkComboBoxText,GtkSpinButton,GtkAdjustment,GtkFrame,GtkGrid,GtkLabel,GtkNotebook,GtkScrolledWindow,GtkIconView,GtkListStore,GtkTreeStore,GtkTreeView,GtkTreeViewColumn,GtkCellRendererToggle,GtkInfoBar,GtkImage,GtkFileChooserButton,GtkFileChooserDialog,GtkFileFilter,GtkColorButton,GtkColorChooserDialog,type GdkRGBA,type GtkDialog,type GtkWidget,type WidgetProperties,type ViewContext,type ProgramMessage,type ViewProgram } from '../../vgtk';
import type { GuestFileEntry, XfconfValue } from '../../vgtk/platform';
import type { BackgroundSnapshot } from './xfdesktop-background-settings';
import type { SpecialIconRow } from './xfdesktop-file-icon-settings';
import { XfceShortcutsEditor, type XfceShortcutsAccelMap } from '../libxfce4ui/xfce-shortcuts-editor';
import { gtkAcceleratorParse } from '../../vgtk/widgets/gtkAccelerator';
import type { ShortcutEntry } from './xfdesktop-keyboard-shortcuts';
import { xfceMessageDialogNew, runXfceMessageDialog } from '../libxfce4ui/xfce-dialogs.view';
import type { XfceMessageDialogSpec } from '../libxfce4ui/xfce-dialogs';

const visible={visible:true};
const margins=(n:number)=>({'margin-top':n,'margin-bottom':n,'margin-start':n,'margin-end':n});
const GTK_RESPONSE_ACCEPT=-3;
const GTK_RESPONSE_HELP=-11;
const clamp01=(v:number)=>Math.min(1,Math.max(0,Number.isFinite(v)?v:0));
const rgbaOf=(value:XfconfValue):GdkRGBA|undefined=>{
	if(!Array.isArray(value)||value.length<4)return undefined;
	// GdkRGBA keeps any double; GtkColorButton here holds [0,1].
	const [red,green,blue,alpha]=value.map(v=>clamp01(Number(v)));
	return {red,green,blue,alpha};
};


const xfdesktopSettingsCss = `
.vgtk-theme .xfdesktop-settings-wallpaper-scroll,
.xfdesktop-settings-wallpaper-scroll {
	min-height: 140px;
	width: 100%;
	box-sizing: border-box !important;
	border: 1px solid var(--vgtk-color-borders, #cfd6e6);
	border-radius: 2px;
	background-color: var(--vgtk-color-theme_base_color, var(--gtk-base, #ffffff));
}
.vgtk-theme .xfdesktop-settings-tree-scroll,
.xfdesktop-settings-tree-scroll {
	min-height: 110px;
	width: 100%;
	box-sizing: border-box !important;
	border: 1px solid var(--vgtk-color-borders, #cfd6e6);
	border-radius: 2px;
	background-color: var(--vgtk-color-theme_base_color, var(--gtk-base, #ffffff));
}
`;

function ensureXfdesktopSettingsStyle(doc: Document | null): void {
	const head = doc?.head;
	if (!head || typeof head.querySelector !== 'function') return;
	if (head.querySelector('style[data-xfdesktop-settings-css]')) return;
	const style = doc.createElement('style');
	style.setAttribute('data-xfdesktop-settings-css', '');
	style.textContent = xfdesktopSettingsCss;
	head.append(style);
}

export function createView(ctx:ViewContext):ViewProgram{
	const widgets=new Map<string,GtkWidget>();let applying=false;
	const register=<T extends GtkWidget>(id:string,w:T):T=>{widgets.set(id,w);w.setProperty('name',id);return w;};
	const root=new GtkBox({orientation:'vertical',spacing:2,...visible});
	ensureXfdesktopSettingsStyle(root.element.ownerDocument);
	Object.assign(root.element.style,{width:'100%',height:'100%',minWidth:'0',minHeight:'0',boxSizing:'border-box',overflow:'hidden'});ctx.root.append(root.element);
	const notebook=new GtkNotebook({...visible,...margins(6),hexpand:true,vexpand:true});
	root.packStart(notebook,true,true);
	// Keep flex-basis auto so natural height measurement includes tab pages,
	// while min-height 0 avoids overflowing the action area. Do not clip the
	// notebook box itself so notebook.frame > header's negative margin covers
	// the frame border above and beside the tabs.
	Object.assign(notebook.element.style,{display:'flex',flexDirection:'column',flex:'1 1 auto',minHeight:'0',minWidth:'0'});
	const stack=notebook.element.querySelector<HTMLElement>(':scope > .g-stack')!;
	Object.assign(stack.style,{flex:'1 1 auto',minHeight:'0',minWidth:'0',gridTemplateRows:'minmax(0,1fr)',gridTemplateColumns:'minmax(0,1fr)'});
	const box=(orientation:'horizontal'|'vertical',spacing=0,props:WidgetProperties={})=>new GtkBox({orientation,spacing,...visible,...props});
	const page=(spacing:number)=>{const p=box('vertical',spacing,margins(12));Object.assign(p.element.style,{minHeight:'0',minWidth:'0',boxSizing:'border-box',overflowY:'auto',overflowX:'hidden'});return p;};
	const tip=(text?:string):WidgetProperties=>text?{'tooltip-text':text}:{};
	const check=(id:string,label:string,active=false,props:WidgetProperties={})=>{
		const w=register(id,new GtkCheckButton({label,'use-underline':true,active,...visible,...props}));
		w.connect('toggled',()=>{if(!applying)ctx.send('setting',{widget:id,property:'active',value:w.getActive()});});return w;
	};
	const combo=(id:string,items:string[],active=0,props:WidgetProperties={})=>{
		const w=register(id,new GtkComboBoxText({active,...visible,...props}));for(const item of items)w.appendText(item);
		Object.assign(w.element.style,{minWidth:'0',maxWidth:'100%'});
		w.connect('changed',()=>{if(!applying)ctx.send('setting',{widget:id,property:'active',value:w.getProperty<number>('active')});});return w;
	};
	const spin=(id:string,lower:number,upper:number,step:number,value:number,pageIncrement:number,props:WidgetProperties={})=>{
		const adjustment=new GtkAdjustment({lower,upper,value,'step-increment':step,'page-increment':pageIncrement});
		const w=register(id,new GtkSpinButton({adjustment,...visible,halign:'start',numeric:true,...props}));
		// GtkSpinButton requests space for the largest adjustment value, not
		// the browser input's default 20 characters.
		w.input.size=Math.max(3,String(upper).length);w.input.style.flex='0 1 auto';w.input.style.width=Math.max(3,String(upper).length)+'ch';
		w.connect('value-changed',()=>{if(!applying)ctx.send('setting',{widget:id,property:'value',value:w.getValue()});});return w;
	};
	// GtkColorButton: use-alpha and title from the glade file; "color-set"
	// is the user's choice, which the binding writes as four doubles.
	const colorDialogs=new Map<GtkColorButton,{dialog:GtkColorChooserDialog;release?:()=>void}>();
	// gtkcolorbutton.c gtk_color_button_clicked and ensure_dialog: one
	// GtkColorChooserDialog per button, titled with the button's title,
	// transient for the settings window, kept and re-presented on the editor
	// page off with the button's color; OK sets the color and emits color-set,
	// Cancel and the window close only hide it (dialog_response).
	const colorButtonClicked=(button:GtkColorButton)=>{
		let entry=colorDialogs.get(button);
		if(!entry){
			const dialog=new GtkColorChooserDialog({title:button.getProperty('title') as string});
			const current={dialog} as {dialog:GtkColorChooserDialog;release?:()=>void};
			const hide=()=>{dialog.hide();current.release?.();current.release=undefined;};
			dialog.connect('response',(_d,response:number)=>{
				if(response===-5){hide();button.chooseRgba(dialog.getRgba());}
				else hide();
			});
			colorDialogs.set(button,entry=current);
		}
		const {dialog}=entry;
		dialog.setUseAlpha(button.getUseAlpha());
		dialog.setShowEditor(false);
		dialog.setRgba(button.getRgba());
		if(!entry.release){
			if(ctx.mountTransient)entry.release=ctx.mountTransient(dialog);
			else{ctx.root.append(dialog.element);entry.release=()=>dialog.element.remove();}
		}
		dialog.present();
	};
	const color=(id:string,useAlpha:boolean,title:string,rgba:GdkRGBA,props:WidgetProperties={})=>{
		const w=register(id,new GtkColorButton({...visible,'use-alpha':useAlpha,title,rgba,...props}));
		w.connect('choose-color',()=>colorButtonClicked(w));
		w.connect('color-set',()=>{if(applying)return;const c=w.getRgba();ctx.send('setting',{widget:id,property:'rgba',value:[c.red,c.green,c.blue,c.alpha]});});
		return w;
	};
	// gtk_label_new_with_mnemonic: the '_' marks the mnemonic, shown when Alt
	// is held. A mnemonic label also carries its mnemonic-widget, which the
	// glade files set for the folder, style, color, icon-type, icon-size and
	// placement labels.
	const label=(text:string,props:WidgetProperties={})=>new GtkLabel({label:text,'use-underline':true,xalign:0,...visible,...props});
	const mlabel=(text:string,widget:GtkWidget,props:WidgetProperties={})=>new GtkLabel({label:text,'use-underline':true,'mnemonic-widget':widget,xalign:0,...visible,...props});
	// gtk_notebook_append_page: the tab label keeps its mnemonic (Alt+letter
	// switches tabs) with no mnemonic-widget of its own.
	const tab=(text:string)=>new GtkLabel({label:text,'use-underline':true,...visible});
	const frame=(title:string,content:GtkWidget,id?:string)=>{
		const f=new GtkFrame({label:title,'shadow-type':'none',...visible});f.add(content);Object.assign(f.element.style,{border:'0',padding:'0',margin:'0',minWidth:'0',minHeight:'0'});
		const legend=f.element.querySelector<HTMLElement>('legend');if(legend)legend.style.fontWeight='bold';if(id)register(id,f);return f;
	};
	const addChecks=(parent:GtkBox,list:[string,string,boolean?,number?,string?][])=>{
		for(const [id,text,value,indent,tooltip] of list)parent.packStart(check(id,text,value,{...(indent?{'margin-start':indent}:{}),...tip(tooltip)}),false,true);
	};
	const icons:Record<string,string>={};
	const images:[GtkImage,string][]=[];
	const icon=(name:string,size=16)=>{const image=new GtkImage({...visible,'icon-name':name,'pixel-size':size,src:icons[name]??''});images.push([image,name]);return image;};
	// The shared xfce_message_dialog_new dialogs the worker sends through the
	// xfce-dialog bridge (the Read the manual question and the help error).
	// xfceMessageDialogNew renders the "Always go directly" check; each toggle
	// and the final response go back to the worker.
	const xfceDialogs=new Set<GtkDialog>();
	// toplevel: xfce_message_dialog with a NULL parent, the process's only
	// window ("Unable to contact settings server" before the dialog exists)
	const mountXfce=(dialog:GtkDialog,toplevel=false):(()=>void)=>{
		if(!toplevel&&ctx.mountTransient)return ctx.mountTransient(dialog);
		root.setVisible(false);
		Object.assign(dialog.element.style,{width:'100%',height:'100%',boxSizing:'border-box'});
		ctx.root.append(dialog.element);dialog.showAll();
		let done=false;
		return ()=>{if(done)return;done=true;dialog.element.remove();root.setVisible(true);};
	};
	const showXfceDialog=(req:{id:number;spec:XfceMessageDialogSpec;icons:Record<string,string>;toplevel?:boolean})=>{
		const iconSource=(name:string,size:number)=>req.icons[name+'@'+size];
		const {dialog}=xfceMessageDialogNew(req.spec,{iconSource,toggled:active=>ctx.send('xfce-dialog-toggled',{id:req.id,active})});
		xfceDialogs.add(dialog);
		void runXfceMessageDialog(dialog,w=>{const release=mountXfce(w,req.toplevel===true);w.connect('destroy',()=>{xfceDialogs.delete(w);release();});})
			.then(response=>ctx.send('xfce-dialog-response',{id:req.id,response}));
	};
	// Background page, in appearance-frame Glade order.
	const background=page(6);
	const info=register('infobar_header',new GtkInfoBar({visible:false}));
	const infoLabel=register('infobar_label',label(''));info.getContentArea().add(infoLabel);background.packStart(info);
	const header=register('label_header',label(''));background.packStart(header);
	const wallpapers=new GtkListStore();
	const iconview=register('iconview_imagelist',new GtkIconView({...visible,model:wallpapers,'text-column':-1,'pixbuf-column':0,'tooltip-column':2,'selection-mode':'browse','column-spacing':1,'row-spacing':1,'item-padding':10,margin:2}));
	const scroll=new GtkScrolledWindow({...visible,hexpand:true,vexpand:true,'shadow-type':'etched-in'});
	scroll.addCssClass('xfdesktop-settings-wallpaper-scroll');
	scroll.add(iconview);background.packStart(scroll,true,true);Object.assign(scroll.element.style,{flex:'1 1 160px',minHeight:'140px',minWidth:'0'});
	iconview.connect('selection-changed',()=>{if(applying)return;const path=iconview.getSelectedPaths()[0];const iter=path&&wallpapers.getIter(path);if(iter)ctx.send('image',String(wallpapers.get(iter,1)));});
	const grid=new GtkGrid({...visible,'row-spacing':6,'column-spacing':12});
	Object.assign(grid.element.style,{alignItems:'center',width:'100%',minWidth:'0'});
	const folder=register('btn_folder',new GtkFileChooserButton({...visible,action:'select-folder',title:'Select a Directory','tooltip-text':'Choose the folder to select wallpapers from.',hexpand:true}));
	Object.assign(folder.element.style,{minWidth:'0',maxWidth:'100%'});
	let chooser:GtkFileChooserDialog|undefined;let releaseChooser:(()=>void)|undefined;
	folder.connect('choose-file',()=>{
		if(chooser||!ctx.mountTransient)return;
		const d=new GtkFileChooserDialog({title:'Select a Directory',action:'select-folder',...visible,'default-width':520,'default-height':360});
		chooser=d;releaseChooser=ctx.mountTransient(d);
		// xfdesktop-background-settings.c:2089-2095 and
		// xfdesktop-mime-type.c: the "Image files" filter, GdkPixbuf
		// formats plus the directory types, the chooser's only filter
		const filter=new GtkFileFilter();filter.setName('Image files');filter.addPixbufFormats();
		for(const type of ['image/jpeg','image/webp','inode/directory','application/x-directory','text/directory'])filter.addMimeType(type);
		d.addFilter(filter);
		d.connect('folder-requested',(_w,path:string,generation:number)=>ctx.send('folder-list',{path,generation}));
		d.connect('response',(_w,id:number)=>{
			if(id===-3&&d.getFilename())ctx.send('folder',d.getFilename());
			chooser=undefined;releaseChooser?.();releaseChooser=undefined;d.destroy();
		});
		d.requestFolder(folder.getFilename()??'/usr/share/wallpapers/darcy');
	});
	const apply=register('btn_folder_apply',new GtkButton({label:'Apply',visible:false}));apply.connect('clicked',()=>ctx.send('folder-apply'));
	const style=combo('combo_style',['None','Centered','Tiled','Stretched','Scaled','Zoomed','Spanning Screens'],5,tip('Specify how the image will be resized to fit the screen.'));
	const colors=combo('combo_colors',['Solid color','Horizontal gradient','Vertical gradient','Transparent'],0,tip('Specify the style of the color drawn behind the backdrop image.'));
	grid.attach(mlabel('_Folder:',folder),0,0);grid.attach(folder,1,0);grid.attach(apply,2,0,2);
	grid.attach(mlabel('St_yle:',style),5,0);grid.attach(style,6,0);
	grid.attach(mlabel('C_olor:',colors),0,1);grid.attach(colors,1,1);
	const black={red:0,green:0,blue:0,alpha:1};
	grid.attach(color('color1_btn',false,'Select First Color',black,tip('Specifies the solid color, or the "left" or "top" color of the gradient.')),2,1);
	grid.attach(color('color2_btn',false,'Select Second Color',black,tip('Specifies the "right" or "bottom" color of the gradient.')),3,1);
	grid.attach(check('chk_apply_to_all','Apply to all _workspaces',true),6,1);background.packStart(grid);
	const cycle=box('horizontal',12);
	Object.assign(cycle.element.style,{alignItems:'center',flexWrap:'wrap',rowGap:'6px'});
	cycle.packStart(check('chk_cycle_backdrop','Change the _background ',false,tip('Automatically select a different background from the current directory.')));
	cycle.packStart(combo('combo_cycle_backdrop_period',['in seconds:','in minutes:','in hours:','at start up','every hour','every day','chronologically'],1,tip('Specify how often the background will change.')));
	cycle.packStart(spin('spin_backdrop_time',1,65535,1,10,10,tip('Amount of time before a different background is selected.')));
	cycle.packStart(check('chk_random_backdrop_order','_Random Order',false,tip('Randomly selects another image from the same directory when the wallpaper is to cycle.')));background.packStart(cycle);
	notebook.appendPage(background,tab('_Background'));
	// Menus page. Hidden unbound legacy mouse button/modifier controls in
	// Glade are intentionally not mapped, as in the WASM reference.
	const menus=page(12);
	const desktopMenu=box('vertical',6,{'margin-start':12,'margin-top':6});
	desktopMenu.packStart(check('chk_show_desktop_menu','Include applications menu on _desktop right click',true));
	const menuOptions=register('box_menu_subopts',box('vertical',6,{'margin-start':12}));
	menuOptions.packStart(check('chk_menu_show_app_icons','Show _application icons in menu',true));desktopMenu.packStart(menuOptions);
	menus.packStart(frame('Desktop Menu',desktopMenu));
	const winMenu=box('vertical',6,{'margin-start':12,'margin-top':6});
	winMenu.packStart(check('chk_show_winlist_menu','Show _window list menu on desktop middle click',true));
	const winOptions=register('box_winlist_subopts',box('vertical',6,{'margin-start':12}));
	addChecks(winOptions,[['chk_winlist_show_app_icons','Sh_ow application icons in menu',true],['chk_show_all_workspaces','List windows on a_ll workspaces',true],['chk_show_winlist_ws_names','Show workspace _names in list',true]]);
	const namesOptions=register('box_winlist_names_subopts',box('vertical',0,{'margin-start':12}));
	namesOptions.packStart(check('chk_show_winlist_ws_submenus','Use _submenus for the windows in each workspace'));winOptions.packStart(namesOptions);
	addChecks(winOptions,[['chk_show_winlist_sticky_once','Show s_ticky windows only in active workspace'],['chk_show_urgent_windows_section','Show a section listing all _urgent windows on other workspaces'],['chk_show_add_remove_workspaces','Show a_dd and remove workspace options in list',true]]);
	winMenu.packStart(winOptions);menus.packStart(frame('Window List Menu',winMenu));notebook.appendPage(menus,tab('_Menus'));
	// Desktop icons.
	const icons_page=page(8);const typeRow=box('horizontal',6);Object.assign(typeRow.element.style,{alignItems:'center',flexWrap:'wrap',rowGap:'6px'});const comboIcons=combo('combo_icons',['None','Minimized application icons','File/launcher icons'],2);typeRow.packStart(mlabel('Icon _type:',comboIcons));typeRow.packStart(comboIcons);icons_page.packStart(typeRow);
	const appearance=new GtkGrid({...visible,'margin-start':12,'margin-top':6,'row-spacing':6,'column-spacing':12});
	appearance.element.style.alignItems='center';
	const iconSizeSpin=spin('spin_icon_size',16,192,2,48,10);appearance.attach(mlabel('Icon _size:',iconSizeSpin),0,0);appearance.attach(iconSizeSpin,1,0);
	appearance.attach(check('chk_custom_font_size','Fo_nt size:'),0,1);appearance.attach(spin('spin_font_size',2,144,1,12,10),1,1);
	appearance.attach(check('chk_custom_font_color','Font co_lor:'),0,2);
	// GtkColorButton's own "title" default is "Pick a Color".
	appearance.attach(color('btn_custom_font_color',true,'Pick a Color',{red:1,green:1,blue:1,alpha:1}),1,2);
	appearance.attach(check('chk_custom_label_bg_color','Label bac_kground color:'),0,3);
	appearance.attach(color('btn_custom_label_bg_color',true,'Pick a Color',{red:0,green:0,blue:0,alpha:0.5}),1,3);
	appearance.attach(check('chk_show_tooltips','Show icon toolt_ips. Size:',true),0,4);appearance.attach(spin('spin_tooltip_size',0,256,4,64,8,tip('Size of the tooltip preview image.')),1,4);
	icons_page.packStart(frame('Appearance',appearance,'box_icons_appearance_settings'));
	const behavior=box('vertical',6,{'margin-start':12,'margin-top':6});
	const orient=box('horizontal',6);Object.assign(orient.element.style,{alignItems:'center',flexWrap:'wrap',rowGap:'6px'});const orientCombo=combo('combo_orientation',['Top Left Vertical','Top Left Horizontal','Top Right Vertical','Top Right Horizontal','Bottom Left Vertical','Bottom Left Horizontal','Bottom Right Vertical','Bottom Right Horizontal']);orient.packStart(mlabel('Placement _direction:',orientCombo));orient.packStart(orientCombo);behavior.packStart(orient);
	addChecks(behavior,[['primary','Show icons only on _primary display'],['chk_single_click','Single click to _activate items'],['chk_single_click_underline','_Underline text on hover',false,12],['chk_confirm_icon_sorting','Show confirmation dialog before arran_ging icons',true]]);
	icons_page.packStart(frame('Behavior',behavior,'box_icons_behavior_settings'));notebook.appendPage(icons_page,tab('Desktop _Icons'));
	// File/Launcher icons.
	const files=page(12);
	const disabled=register('infobar_file_launcher_icons_disabled',new GtkInfoBar({visible:false}));
	const disabledContent=disabled.getContentArea();disabledContent.setProperty('spacing',16);
	disabledContent.add(icon('info'));
	disabledContent.add(label('File/Launcher icons are not enabled. You can enable them from the "Desktop Icons" tab.',{wrap:true}));files.packStart(disabled);
	const fileContent=register('tab_file_launcher_icons_content',box('vertical',18));fileContent.element.style.minHeight='0';
	const general=box('vertical',6,{'margin-start':12,'margin-top':6});
	addChecks(general,[['chk_show_hidden_files','Show hidden files on the desktop'],['chk_show_thumbnails','Show t_humbnails',true,undefined,'Select this option to display preview-able files on the desktop as automatically generated thumbnail icons.'],['chk_show_delete_option','Show "Delete" option in file context menu',true],['chk_sort_folders_before_files','_Arrange folders before files',true]]);
	fileContent.packStart(frame('General',general));
	const emblems=box('vertical',6,{'margin-start':12,'margin-top':6});
	addChecks(emblems,[
		['chk_show_emblems','Show _emblems on file icons',true,undefined,'Unchecking this hides all of the emblems below, without changing their individual settings.'],
		['chk_show_user_assigned_emblem','Show user-assi_gned emblems',true,12,"Select this option to show emblems that were manually assigned to a file, e.g. via Thunar's Properties dialog."],
		['chk_show_symlink_emblem','Show _symlink emblem',true,12,'Select this option to overlay an emblem on desktop icons that are symbolic links.'],
		['chk_show_readonly_emblem','Show _read-only emblem',true,12,"Select this option to overlay an emblem on desktop icons for files you don't have permission to write to."],
		['chk_show_unreadable_emblem','Show _unreadable emblem',true,12,"Select this option to overlay an emblem on desktop icons for files you don't have permission to read."],
	]);
	fileContent.packStart(frame('Emblems',emblems));
	// special_icon_list_init: one column, spacing 6, a toggle cell bound to
	// COL_ICON_ENABLED and COL_ICON_SENSITIVE, then the icon and the name.
	// vgtk's simple column draws the icon before the toggle and greys only
	// the toggle (see the port report for the packed-cell API it needs).
	const tree=new GtkTreeStore(),treeView=register('treeview_default_icons',new GtkTreeView({model:tree,...visible,'headers-visible':false}));
	const toggle=new GtkCellRendererToggle();
	const column=new GtkTreeViewColumn({textColumn:1,iconColumn:0,iconSize:16,spacing:6,expand:true,toggleColumn:2,toggleSensitiveColumn:3,toggleRenderer:toggle});
	column.connect('toggled',(_c,path:number[])=>ctx.send('special-toggle',[...path]));
	treeView.appendColumn(column);
	const treeScroll=new GtkScrolledWindow({...visible,'margin-start':12,'margin-top':6,'shadow-type':'etched-in','hscrollbar-policy':'never',vexpand:true});treeScroll.addCssClass('xfdesktop-settings-tree-scroll');treeScroll.add(treeView);
	const treeFrame=frame('Default Icons',treeScroll);Object.assign(treeFrame.element.style,{display:'flex',flexDirection:'column'});Object.assign(treeScroll.element.style,{flex:'1 1 auto',minHeight:'110px'});fileContent.packStart(treeFrame,true,true);files.packStart(fileContent,true,true);notebook.appendPage(files,tab('_File/Launcher Icons'));
	// xfdesktop_keyboard_shortcut_settings_init: the libxfce4ui editor over
	// the worker's GtkAccelMap. Lookups come from the snapshot the worker
	// sends when the editor is built; gtk_accel_map_foreach_unfiltered and
	// gtk_accel_map_change_entry are round trips to the worker, which saves
	// accels.scm on the change.
	const keyboard=page(12);keyboard.element.style.minHeight='0';
	let shortcuts:XfceShortcutsEditor|undefined;
	let accelRequest=0;
	const accelPending=new Map<number,(value:unknown)=>void>();
	const accelCall=<T,>(type:string,payload:Record<string,unknown>)=>new Promise<T>(resolve=>{
		const id=++accelRequest;accelPending.set(id,value=>resolve(value as T));ctx.send(type,{...payload,id} as never);
	});
	// gtk_dialog_run of a transient dialog: the shared WM frame, or an inert
	// overlay in the settings window until that adapter is present
	const mountEditorDialog=(dialog:GtkDialog):(()=>void)=>{
		let release:()=>void;
		if(ctx.mountTransient)release=ctx.mountTransient(dialog);
		else{
			const previous=ctx.root.ownerDocument.activeElement as HTMLElement|null;
			const children=[...ctx.root.children] as HTMLElement[];
			const inert=children.map(child=>child.inert);
			for(const child of children)child.inert=true;
			ctx.root.append(dialog.element);
			release=()=>{dialog.element.remove();children.forEach((child,i)=>{child.inert=inert[i];});if(previous?.isConnected)previous.focus({preventScroll:true});};
		}
		let done=false;
		return ()=>{if(!done){done=true;release();}};
	};
	const createShortcutsEditor=(sections:{name:string;entries:(ShortcutEntry&{accelerator:string})[]}[],editorIcons:Record<string,string>)=>{
		// the editor is built once; later accel map changes from accels.scm
		// do not relabel its buttons
		if(shortcuts)return;
		const current=new Map(sections.flatMap(section=>section.entries.map(entry=>[entry.path,entry.accelerator] as const)));
		const accelMap:XfceShortcutsAccelMap={
			lookupEntry:path=>{const accel=current.get(path);return accel===undefined?undefined:accel?gtkAcceleratorParse(accel):{key:0,mods:0};},
			foreachUnfiltered:async func=>{for(const [path,key,mods,changed] of await accelCall<[string,number,number,boolean][]>('accel-foreach',{}))func(path,key,mods,changed);},
			changeEntry:(path,key,mods,replace)=>accelCall<boolean>('accel-change',{path,key,mods,replace}),
		};
		shortcuts=new XfceShortcutsEditor(sections.map(section=>({sectionName:section.name,entries:section.entries.map(entry=>({accelPath:entry.path,menuItemLabelText:entry.label??'',defaultAccelerator:entry.defaultAccelerator,hasCallback:true}))})),accelMap,{
			mountTransient:mountEditorDialog,keyboardGrab:ctx.keyboardGrab,
			iconSource:name=>editorIcons[name],
			warning:(domain,text)=>ctx.send('warn',{domain,message:text}),
		});
		Object.assign(shortcuts.element.style,{flex:'1 1 auto',minHeight:'0',minWidth:'0'});
		keyboard.packStart(shortcuts,true,true);
	};notebook.appendPage(keyboard,tab('_Keyboard Shortcuts'));
	// The action area: _Help (secondary, response -11) and _Close (-3).
	const actions=box('horizontal',6,{'margin-top':2,'margin-bottom':6,'margin-start':6,'margin-end':6});
	Object.assign(actions.element.style,{flexShrink:'0',alignItems:'center'});
	const help=new GtkButton({label:'_Help','use-underline':true,...visible,image:icon('help-browser')});Object.assign(help.element.style,{minWidth:'72px',flex:'0 0 auto'});help.connect('clicked',()=>ctx.send('response',GTK_RESPONSE_HELP));
	const close=new GtkButton({label:'_Close','use-underline':true,...visible,image:icon('window-close-symbolic')});Object.assign(close.element.style,{minWidth:'72px',flex:'0 0 auto'});close.connect('clicked',()=>ctx.send('response',GTK_RESPONSE_ACCEPT));
	actions.packStart(help,false,false);actions.packEnd(close,false,false);root.packEnd(actions,false,true);
	// GtkDialog's Escape binding and XfceTitledDialog's Ctrl+w and Ctrl+W
	// run "close", which sends the dialog a delete event.
	const keydown=(event:KeyboardEvent)=>{
		if(event.defaultPrevented||xfceDialogs.size||chooser)return;
		const escape=event.key==='Escape'&&!event.ctrlKey&&!event.altKey&&!event.shiftKey&&!event.metaKey;
		const ctrlW=(event.key==='w'||event.key==='W')&&event.ctrlKey&&!event.altKey&&!event.metaKey;
		if(escape||ctrlW){event.preventDefault();ctx.requestClose();}
	};
	ctx.root.addEventListener('keydown',keydown);
	// configure-event: the size gtk_window_get_size reports at close.
	let lastSize='';
	const observer=new ResizeObserver(()=>{
		const width=Math.round(ctx.root.clientWidth),height=Math.round(ctx.root.clientHeight);
		const size=width+'x'+height;
		if(width>0&&height>0&&size!==lastSize){lastSize=size;ctx.send('configure',{width,height});}
	});
	observer.observe(ctx.root);
	let wallpaperFilenames:string[]=[];
	function updateBackground(s:BackgroundSnapshot){
		folder.setFilename(s.folder||'/usr/share/wallpapers/darcy');
		header.setText(s.label);info.setVisible(!!s.infobar);infoLabel.setText(s.infobar??'');
		for(const [i,option] of Array.from(style.select.options).entries())option.disabled=!s.styles[i];
		const sameList=s.rows.length===wallpaperFilenames.length&&s.rows.every((row,i)=>row.filename===wallpaperFilenames[i]);
		if(sameList){
			const iters=wallpapers.getRows();
			for(let i=0;i<s.rows.length;i++){
				const iter=iters[i],nextUrl=s.rows[i].url??'';
				if(iter&&wallpapers.get(iter,0)!==nextUrl)wallpapers.set(iter,0,nextUrl);
			}
		}else{
			wallpapers.clear();
			wallpaperFilenames=s.rows.map(row=>row.filename);
			for(const row of s.rows)wallpapers.append([row.url??'',row.filename,row.tooltip]);
		}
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
							else if(w instanceof GtkColorButton&&property==='rgba'){const c=rgbaOf(value);if(c)w.setRgba(c);}
							else w.setProperty(property,value);
						}break;
					}
					case 'icons':{
						Object.assign(icons,message.payload as Record<string,string>);
						for(const [image,name] of images)if(icons[name])image.setProperty('src',icons[name]);
						break;
					}
					case 'background':updateBackground(message.payload as unknown as BackgroundSnapshot);break;
					case 'folder-list':{const {path,generation,entries}=message.payload as unknown as {path:string;generation:number;entries:GuestFileEntry[]};chooser?.setDirectory(path,entries,generation);break;}
					case 'special-icons':{
						tree.clear();for(const row of message.payload as unknown as SpecialIconRow[]){const iter=tree.append([row.iconUrl??'',row.name,row.enabled,row.sensitive]);for(const child of row.children)tree.append([child.iconUrl??'',child.name,child.enabled,child.sensitive],iter);}
						treeView.expandAll();break;
					}
					case 'shortcuts':{const {sections,icons:editorIcons}=message.payload as unknown as {sections:{name:string;entries:(ShortcutEntry&{accelerator:string})[]}[];icons:Record<string,string>};createShortcutsEditor(sections,editorIcons);break;}
					case 'accel-reply':{const {id,value}=message.payload as {id:number;value:unknown};accelPending.get(id)?.(value);accelPending.delete(id);break;}
					case 'xfce-dialog':showXfceDialog(message.payload as unknown as {id:number;spec:XfceMessageDialogSpec;icons:Record<string,string>;toplevel?:boolean});break;
				}
			}finally{applying=false;}
		},
		dispose(){
			observer.disconnect();ctx.root.removeEventListener('keydown',keydown);
			for(const dialog of xfceDialogs)dialog.destroy();xfceDialogs.clear();
			releaseChooser?.();chooser?.destroy();for(const {dialog,release} of colorDialogs.values()){release?.();dialog.destroy();}colorDialogs.clear();shortcuts?.cancelCapture();for(const resolve of accelPending.values())resolve(false);accelPending.clear();root.destroy();
		},
	};
}
