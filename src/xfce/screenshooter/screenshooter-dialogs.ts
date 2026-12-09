// xfce4-screenshooter 1.11.1, lib/screenshooter-dialogs.c (GPL-2.0-or-later).
import { GtkBox, GtkButton, GtkCheckButton, GtkComboBoxText, GtkDialog, GtkEntry, GtkFrame, GtkGrid, GtkImage, GtkLabel, GtkListStore, GtkRadioButton, GtkScrolledWindow, GtkSpinButton, GtkToggleButton, GtkToolbar, GtkTreeView, GtkTreeViewColumn, GtkWidget } from '../../vgtk';
import { Action, Region, RESPONSE_PREFERENCES, type ScreenshotData } from './screenshooter-global';
import { dragSourceSet } from '../../vgtk/widgets/drag';
export const Response = { Reject:-2, Accept:-3, Delete:-4, Ok:-5, Cancel:-6, Close:-7, Help:-11, Preferences:RESPONSE_PREFERENCES } as const;
export interface Application { id: string; name: string; command: string; icon?: string }
import type { CustomAction } from './screenshooter-custom-actions';
export type { CustomAction } from './screenshooter-custom-actions';
type DialogData = Pick<ScreenshotData,'region'|'showMouse'|'showBorder'|'delay'|'action'|'showInFolder'|'app'|'appInfo'|'customActionName'|'customActionCommand'>;
export function cbFullscreenScreenToggled(tb: GtkToggleButton, sd: DialogData): void { if (tb.getActive()) sd.region = Region.Fullscreen; }
export function cbActiveWindowToggled(tb: GtkToggleButton, sd: DialogData): void { if (tb.getActive()) sd.region = Region.ActiveWindow; }
export function cbRectangleToggled(tb: GtkToggleButton, sd: DialogData): void { if (tb.getActive()) sd.region = Region.Select; }
export function cbRadiobuttonActivate(_tb: GtkToggleButton, widget: GtkDialog): void { widget.response(Response.Ok); }
export function cbShowBorderToggled(tb: GtkToggleButton, sd: DialogData): void { sd.showBorder = tb.getActive() ? 1 : 0; }
export function cbShowMouseToggled(tb: GtkToggleButton, sd: DialogData): void { sd.showMouse = tb.getActive() ? 1 : 0; }
export function cbSaveToggled(tb: GtkToggleButton, sd: DialogData): void { if (tb.getActive()) sd.action = Action.Save; }
export function cbShowInFolderToggled(tb: GtkToggleButton, sd: DialogData): void { sd.showInFolder = tb.getActive(); }
export function cbToggleSetSensi(tb: GtkToggleButton, widget: GtkWidget): void { widget.setSensitive(tb.getActive()); }
export function cbToggleSetInsensi(tb: GtkToggleButton, widget: GtkWidget): void { widget.setSensitive(!tb.getActive()); }
export function cbOpenToggled(tb: GtkToggleButton, sd: DialogData): void { if (tb.getActive()) sd.action = Action.Open; }
export function cbCustomActionToggled(tb: GtkToggleButton, sd: DialogData): void { if (tb.getActive()) sd.action = Action.CustomAction; }
export function cbClipboardToggled(tb: GtkToggleButton, sd: DialogData): void { if (tb.getActive()) sd.action = Action.Clipboard; }
export function cbDelaySpinnerChanged(spinner: GtkSpinButton, sd: DialogData): void { sd.delay = spinner.getValueAsInt(); }
export function cbComboActiveItemChanged(box: GtkComboBoxText, sd: DialogData, apps: readonly Application[]): void {
	const app = apps[box.getProperty<number>('active')];
	if (!app) return;
	sd.app = app.command;
	sd.appInfo = app.id;
}
export function cbCustomActionComboActiveItemChanged(box: GtkComboBoxText, sd: DialogData, actions: readonly CustomAction[]): void {
	const action = actions[box.getProperty<number>('active')];
	if (!action) return;
	sd.customActionName = action.name;
	sd.customActionCommand = action.command;
}
export function addItem(app: Application, store: Application[]): void { store.push({...app}); }
export function populateListstore(apps: readonly Application[]): Application[] {
	const store: Application[] = [];
	for (const app of apps) addItem(app, store);
	return store;
}
export function setDefaultItem(combo: GtkComboBoxText, sd: DialogData, apps: readonly Application[]): void {
	if (!apps.length) { sd.app = 'none'; sd.appInfo = null; return; }
	let index = -1;
	for (let i=0;i<apps.length;i++) if(apps[i].command===sd.app)index=i;
	combo.setProperty('active', index < 0 && apps.length ? 0 : index);
	cbComboActiveItemChanged(combo, sd, apps);
}
export function customActionLoadLastUsed(combo: GtkComboBoxText, sd: DialogData, actions: readonly CustomAction[]): void {
	if (!actions.length) { sd.customActionName = sd.customActionCommand = 'none'; return; }
	const index = actions.findIndex(action => action.command === sd.customActionCommand);
	combo.setProperty('active', index < 0 && actions.length ? 0 : index);
	cbCustomActionComboActiveItemChanged(combo, sd, actions);
}
export function screenshotGetThumbnail(width: number, height: number): {width:number;height:number} {
	return width >= height ? {width:200,height:Math.floor(200*height/width)} : {width:Math.floor(125*width/height),height:125};
}
// preview_drag_begin: gtk_drag_source_set_icon_pixbuf (widget, thumbnail)
export function previewDragBegin(preview:GtkImage):{element:Element;x:number;y:number}{
	return {element:preview.element.querySelector('img')??preview.element,x:-2,y:-2};
}
// preview_drag_data_get: gtk_selection_data_set_pixbuf as image/png
export function previewDragData(screenshot:Uint8Array):string{
	let binary='';
	for(let i=0;i<screenshot.length;i+=0x8000)binary+=String.fromCharCode(...screenshot.subarray(i,i+0x8000));
	return 'data:image/png;base64,'+btoa(binary);
}
// preview_drag_end: try to put ourself on top again
export function previewDragEnd(dialog:GtkDialog):void{dialog.present();}
export function cbDialogResponse(dialog: GtkDialog, response: number, handlers: { help():void; capture():void; preferences():void; cancel():void }): void {
	if (response === Response.Help) handlers.help();
	else if (response === Response.Ok) { dialog.destroy(); handlers.capture(); }
	else if (response === Response.Preferences) handlers.preferences();
	else { dialog.destroy(); handlers.cancel(); }
}
const box = (spacing: number, properties: Record<string, unknown> = {}) => new GtkBox({orientation:'vertical',spacing, ...properties});
const header = (label: string, valign = 'start') => new GtkLabel({label:'<span weight="bold" stretch="semiexpanded">'+label+'</span>','use-markup':true,halign:'start',valign});
const margins = {'margin-top':0,'margin-bottom':6,'margin-start':12,'margin-end':0};
function dialogMainBox(dialog: GtkDialog): GtkBox {
	const mainBox = box(10,{hexpand:true,vexpand:true,'margin-top':6,'margin-bottom':0,'margin-start':12,'margin-end':12,'border-width':12});
	// GtkContainer border-width is not implemented in the currently merged vgtk.
	mainBox.element.style.padding = '12px';
	dialog.getContentArea().packStart(mainBox,true,true);
	return mainBox;
}
function makeDialog(buttons: readonly (readonly [string,number])[]): GtkDialog {
	const dlg = new GtkDialog({title:'Screenshot',resizable:false,'icon-name':'camera-photo','border-width':0});
	for (const [label,response] of buttons) dlg.addButton(label,response);
	dlg.setDefaultResponse(Response.Ok);
	Object.assign(dlg.getActionArea().element.style,{padding:'6px 10px 10px 10px',boxSizing:'border-box'});
	return dlg;
}
function activateRadio(radio: GtkRadioButton, dlg: GtkDialog): void {
	radio.connect('activate',()=>cbRadiobuttonActivate(radio,dlg));
	// GTK activation means keyboard activation, not the ordinary mouse toggle.
	radio.connect('key-press-event',(_sender,event:KeyboardEvent)=>{
		if (event.key==='Enter') { cbRadiobuttonActivate(radio,dlg); return true; }
		return false;
	});
}
export function screenshooterRegionDialogShow(sd: DialogData, plugin: boolean, handlers: Parameters<typeof cbDialogResponse>[2]): GtkDialog {
	const dialog = screenshooterRegionDialogNew(sd,plugin);
	dialog.connect('response',(_sender,response:number)=>cbDialogResponse(dialog,response,handlers));
	dialog.connect('key-press-event',(_sender,event:KeyboardEvent)=>{
		if (event.key==='F1') { handlers.help(); return true; }
		return false;
	});
	return dialog;
}
export function screenshooterRegionDialogNew(sd: DialogData, plugin = false): GtkDialog {
	const dlg = makeDialog(plugin ? [['Preferences',Response.Preferences],['Help',Response.Help],['Close',Response.Ok]] : [['Help',Response.Help],['Preferences',Response.Preferences],['Cancel',Response.Cancel],['OK',Response.Ok]]);
	dlg.setProperty('default-width', 440);
	let mainBox = dialogMainBox(dlg);
	const grid = new GtkGrid({'column-spacing':32});
	mainBox.packStart(grid,true,true);
	mainBox = box(6);
	grid.attach(mainBox,0,0,1,2);
	mainBox.add(header('Region to capture'));
	let area = box(6,{hexpand:true,vexpand:true,...margins});
	mainBox.add(area);
	const fullscreenButton = new GtkRadioButton({label:'Entire screen',active:sd.region===Region.Fullscreen,'tooltip-text':'Take a screenshot of the entire screen'});
	area.packStart(fullscreenButton,false,false);
	fullscreenButton.connect('toggled',()=>cbFullscreenScreenToggled(fullscreenButton,sd));
	activateRadio(fullscreenButton,dlg);
	const activeWindowButton = new GtkRadioButton({group:fullscreenButton,label:'Active window',active:sd.region===Region.ActiveWindow,'tooltip-text':'Take a screenshot of the active window'});
	area.packStart(activeWindowButton,false,false);
	activeWindowButton.connect('toggled',()=>cbActiveWindowToggled(activeWindowButton,sd));
	activateRadio(activeWindowButton,dlg);
	const rectangleButton = new GtkRadioButton({group:fullscreenButton,label:'Select a region',active:sd.region===Region.Select,'tooltip-text':'Select a region to be captured by clicking a point of the screen without releasing the mouse button, dragging your mouse to the other corner of the region, and releasing the mouse button.\n\nPress Ctrl while dragging to move the region.'});
	area.packStart(rectangleButton,false,false);
	rectangleButton.connect('toggled',()=>cbRectangleToggled(rectangleButton,sd));
	activateRadio(rectangleButton,dlg);
	mainBox.add(header('Options'));
	area=box(6,{hexpand:true,vexpand:true,...margins});
	mainBox.add(area);
	const mouse = new GtkCheckButton({label:'Capture the mouse pointer',active:sd.showMouse===1,'tooltip-text':'Display the mouse pointer on the screenshot'});
	area.packStart(mouse,false,false);
	mouse.connect('toggled',()=>cbShowMouseToggled(mouse,sd));
	const border = new GtkCheckButton({label:'Capture the window border',active:sd.showBorder===1,sensitive:sd.region===Region.ActiveWindow,'tooltip-text':'Display the window border on the screenshot.\nDisabling this option has no effect for CSD windows.'});
	area.packStart(border,false,false);
	border.connect('toggled',()=>cbShowBorderToggled(border,sd));
	fullscreenButton.connect('toggled',()=>cbToggleSetInsensi(fullscreenButton,border));
	rectangleButton.connect('toggled',()=>cbToggleSetInsensi(rectangleButton,border));
	mainBox=box(6);
	grid.attach(mainBox,1,0,1,1);
	mainBox.packStart(header('Delay before capturing'),false,false);
	area=box(0,{hexpand:false,vexpand:false,...margins});
	mainBox.packStart(area,false,false);
	const spinnerBox=new GtkBox({orientation:'horizontal',spacing:4});
	area.packStart(spinnerBox,false,false);
	const spinner=new GtkSpinButton({lower:0,upper:60,step:1,value:sd.delay,'tooltip-text':'Delay in seconds before the screenshot is taken'});
	spinnerBox.packStart(spinner,false,false);
	spinnerBox.packStart(new GtkLabel({label:'seconds'}),false,false);
	spinner.connect('value-changed',()=>cbDelaySpinnerChanged(spinner,sd));
	dlg.showAll();
	const focused=[undefined,fullscreenButton,activeWindowButton,rectangleButton][sd.region];
	dlg.connect('present',()=>focused?.grabFocus());
	return dlg;
}
export function screenshooterActionsDialogNew(sd: DialogData, applications: readonly Application[], actions: readonly CustomAction[], previewUrl: string, clipboardPersistence: boolean, screenshot?: Uint8Array, previewSize?: {width:number;height:number}): GtkDialog {
	const dlg=makeDialog([['Help',Response.Help],['Back',Response.Reject],['Cancel',Response.Cancel],['OK',Response.Ok]]);
	dlg.setProperty('default-width', 500);
	// Fall back to Save if the remembered action has no available handler.
	if ((sd.action & Action.Open) && !applications.length) sd.action = Action.Save;
	if ((sd.action & Action.CustomAction) && !actions.length) sd.action = Action.Save;
	if ((sd.action & Action.Clipboard) && !clipboardPersistence) sd.action = Action.Save;
	let outer=dialogMainBox(dlg);
	const grid=new GtkGrid({'column-spacing':20});
	Object.assign(grid.element.style,{gridTemplateColumns:'minmax(0, 1fr) auto',minWidth:'0',maxWidth:'100%'});
	outer.packStart(grid,true,true);
	outer=box(6,{hexpand:true,vexpand:true,...margins});
	outer.element.style.minWidth='0';
	grid.attach(outer,0,0,1,1);
	outer.packStart(header('Action'),false,false);
	const actionsGrid=new GtkGrid({'row-spacing':6,'column-spacing':6});
	Object.assign(actionsGrid.element.style,{gridTemplateColumns:'auto minmax(0, 1fr)',minWidth:'0',maxWidth:'100%'});
	outer.packStart(actionsGrid,true,true);
	const save=new GtkRadioButton({label:'Save',active:Boolean(sd.action&Action.Save),'tooltip-text':'Save the screenshot to a file'});
	save.connect('toggled',()=>cbSaveToggled(save,sd));
	activateRadio(save,dlg);
	actionsGrid.attach(save,0,0);
	const showInFolder=new GtkCheckButton({label:'Show in Folder',active:sd.showInFolder,'margin-start':25,'tooltip-text':'Shows the saved file in the folder',sensitive:save.getActive()});
	showInFolder.connect('toggled',()=>cbShowInFolderToggled(showInFolder,sd));
	save.connect('toggled',()=>cbToggleSetSensi(save,showInFolder));
	actionsGrid.attach(showInFolder,0,1);
	let radio=save;
	if (clipboardPersistence) {
		const clip=new GtkRadioButton({group:radio,label:'Copy to the clipboard',active:Boolean(sd.action&Action.Clipboard),'tooltip-text':'Copy the screenshot to the clipboard so that it can be pasted later'});
		clip.connect('toggled',()=>cbClipboardToggled(clip,sd));
		activateRadio(clip,dlg);
		actionsGrid.attach(clip,0,2);
		radio=clip;
	}
	const apps=populateListstore(applications);
	const open=new GtkRadioButton({group:radio,label:'Open with:',active:Boolean(sd.action&Action.Open)&&apps.length>0,sensitive:apps.length>0,'tooltip-text':apps.length?'Open the screenshot with the chosen application':'No image applications are installed'});
	open.connect('toggled',()=>cbOpenToggled(open,sd));
	activateRadio(open,dlg);
	actionsGrid.attach(open,0,3);
	const appCombo=new GtkComboBoxText({'tooltip-text':'Application to open the screenshot'});
	Object.assign(appCombo.element.style,{minWidth:'0',maxWidth:'100%'});
	for (const app of apps) appCombo.append(app.id,app.name);
	setDefaultItem(appCombo,sd,apps);
	appCombo.connect('changed',()=>cbComboActiveItemChanged(appCombo,sd,apps));
	appCombo.setSensitive(apps.length>0&&open.getActive());
	open.connect('toggled',()=>cbToggleSetSensi(open,appCombo));
	actionsGrid.attach(appCombo,1,3);
	if (actions.length) {
		const custom=new GtkRadioButton({group:open,label:'Custom Action:',active:Boolean(sd.action&Action.CustomAction),'tooltip-text':'Execute the selected custom action'});
		custom.connect('toggled',()=>cbCustomActionToggled(custom,sd));
		activateRadio(custom,dlg);
		actionsGrid.attach(custom,0,4);
		const combo=new GtkComboBoxText({'tooltip-text':'Custom action to execute'});
		Object.assign(combo.element.style,{minWidth:'0',maxWidth:'100%'});
		for (const [index,action] of actions.entries()) combo.append(String(index),action.name);
		customActionLoadLastUsed(combo,sd,actions);
		combo.setSensitive(custom.getActive());
		combo.connect('changed',()=>cbCustomActionComboActiveItemChanged(combo,sd,actions));
		custom.connect('toggled',()=>cbToggleSetSensi(custom,combo));
		actionsGrid.attach(combo,1,4);
	}
	const previewBox=box(6);
	grid.attach(previewBox,1,0);
	previewBox.packStart(header('Preview','center'),false,false);
	const evbox=box(0);
	const preview=new GtkImage({src:previewUrl});
	// Reserve the thumbnail's intrinsic layout box before the data URL decodes
	// so initial dialog requisition measures the full preview column width.
	if(previewSize){
		preview.image.width=previewSize.width;
		preview.image.height=previewSize.height;
		preview.image.style.width=`${previewSize.width}px`;
		preview.image.style.height=`${previewSize.height}px`;
	}
	evbox.packStart(preview,false,false);
	previewBox.packStart(evbox,false,false);
	// DND for the preview image: gtk_drag_source_set (evbox, GDK_BUTTON1_MASK,
	// NULL, 0, GDK_ACTION_COPY) with the image targets, which are image/png
	// alone for the session's gdk-pixbuf
	if(screenshot){
		const data=previewDragData(screenshot);
		const release=dragSourceSet(evbox,()=>({type:'image/png',value:data}),{actions:'copy',icon:()=>previewDragBegin(preview)});
		evbox.connect('drag-end',()=>previewDragEnd(dlg));
		dlg.connect('destroy',release);
	}
	dlg.showAll();
	return dlg;
}

interface CustomActionDialogData {
	name:GtkEntry;cmd:GtkEntry;treeView:GtkTreeView;liststore:GtkListStore;updating:boolean;
}
function selectedAction(data:CustomActionDialogData){
	const path=data.treeView.getSelectedPaths()[0];
	return path?data.liststore.getIter(path):undefined;
}
export function cbCustomActionTreeSelection(data:CustomActionDialogData):void{
	const iter=selectedAction(data);
	data.name.setSensitive(Boolean(iter));data.cmd.setSensitive(Boolean(iter));
	if(iter){
		data.updating=true;
		try{data.name.setText(data.liststore.get<string>(iter,0));data.cmd.setText(data.liststore.get<string>(iter,1));}
		finally{data.updating=false;}
	}
}
export function cbCustomActionValuesChanged(data:CustomActionDialogData):void{
	if(data.updating)return;
	const iter=selectedAction(data);
	if(iter){data.liststore.set(iter,0,data.name.getText());data.liststore.set(iter,1,data.cmd.getText());}
}
export function cbCustomActionAdd(data:CustomActionDialogData):void{
	const iter=data.liststore.append(['','']);
	data.treeView.selectPath(data.liststore.getPath(iter));
	data.name.setText('');data.cmd.setText('');data.name.grabFocus();
}
export function cbCustomActionDelete(data:CustomActionDialogData):void{
	const iter=selectedAction(data);
	if(iter){data.name.setText('');data.cmd.setText('');data.liststore.remove(iter);cbCustomActionTreeSelection(data);}
}
export function screenshooterPreferenceDialogNew(actions:readonly CustomAction[],icons:Readonly<Record<string,string>>={}):{dialog:GtkDialog;getActions():CustomAction[]}{
	const dialog=new GtkDialog({title:'Preferences',modal:true,'default-width':380,'icon-name':'camera-photo'});
	dialog.addButton('Close',Response.Close);dialog.setDefaultResponse(Response.Close);
	Object.assign(dialog.getActionArea().element.style,{padding:'6px 10px 10px 10px',boxSizing:'border-box'});
	const main=dialogMainBox(dialog);
	main.packStart(header('Custom Actions'),false,false);
	const gridMargins={'margin-top':6,'margin-bottom':0,'margin-start':12,'margin-end':12,'row-spacing':6,'column-spacing':6};
	let grid=new GtkGrid(gridMargins);
	main.packStart(grid,true,true);
	grid.attach(new GtkImage({'icon-name':'dialog-information',src:icons['dialog-information']??'','pixel-size':32}),0,0);
	grid.attach(new GtkLabel({label:'You can configure custom actions that will be available to handle screenshots after they are captured.',wrap:true,'max-width-chars':30,hexpand:true}),1,0);
	const frame=new GtkFrame({'margin-top':6,'margin-bottom':0});
	const hbox=new GtkBox({orientation:'horizontal',hexpand:true,vexpand:true});
	frame.add(hbox);main.packStart(frame,false,false);
	const scrolled=new GtkScrolledWindow({'min-content-height':200});
	const store=new GtkListStore(['string','string']);
	for(const action of actions)store.append([action.name,action.command]);
	const tree=new GtkTreeView({model:store,'selection-mode':'single'});
	tree.appendColumn(new GtkTreeViewColumn({title:'Custom Action',textColumn:0,expand:true}));
	const listBox=new GtkBox({orientation:'horizontal'});
	listBox.packStart(tree,true,true);scrolled.add(listBox);hbox.packStart(scrolled,true,true);
	const toolbar=new GtkToolbar({orientation:'vertical','toolbar-style':'icons'});
	const add=new GtkButton({'tooltip-text':'Add custom action'});
	add.add(new GtkImage({'icon-name':'list-add-symbolic',src:icons['list-add-symbolic']??'','pixel-size':16}));
	const remove=new GtkButton({'tooltip-text':'Remove selected custom action'});
	remove.add(new GtkImage({'icon-name':'list-remove-symbolic',src:icons['list-remove-symbolic']??'','pixel-size':16}));
	toolbar.insert(add,-1);toolbar.insert(remove,-1);hbox.packEnd(toolbar,false,false);
	grid=new GtkGrid({...gridMargins,vexpand:true});
	Object.assign(grid.element.style,{gridTemplateColumns:'auto minmax(0, 1fr)',width:'100%',minWidth:'0',maxWidth:'100%',boxSizing:'border-box'});
	main.packStart(grid,true,true);
	grid.attach(new GtkLabel({label:'Name',xalign:1,'tooltip-text':'Name of the action that will be displayed in Actions dialog'}),0,0);
	const name=new GtkEntry({sensitive:false,hexpand:true});
	Object.assign(name.element.style,{minWidth:'0',maxWidth:'100%',width:'100%',boxSizing:'border-box'});
	Object.assign(name.input.style,{minWidth:'0',width:'100%'});
	grid.attach(name,1,0);
	grid.attach(new GtkLabel({label:'Command','tooltip-text':'Command that will be executed for this custom action'}),0,1);
	const cmd=new GtkEntry({sensitive:false,hexpand:true});
	Object.assign(cmd.element.style,{minWidth:'0',maxWidth:'100%',width:'100%',boxSizing:'border-box'});
	Object.assign(cmd.input.style,{minWidth:'0',width:'100%'});
	grid.attach(cmd,1,1);
	grid.attach(new GtkLabel({label:'Use %f as a placeholder for location of the screenshot captured',hexpand:true,wrap:true,'max-width-chars':30}),1,2);
	const data:CustomActionDialogData={name,cmd,treeView:tree,liststore:store,updating:false};
	tree.connect('selection-changed',()=>cbCustomActionTreeSelection(data));
	name.connect('changed',()=>cbCustomActionValuesChanged(data));
	cmd.connect('changed',()=>cbCustomActionValuesChanged(data));
	add.connect('clicked',()=>cbCustomActionAdd(data));
	remove.connect('clicked',()=>cbCustomActionDelete(data));
	dialog.showAll();
	return {dialog,getActions:()=>store.getRows().map(iter=>({name:store.get<string>(iter,0),command:store.get<string>(iter,1)}))};
}
export async function screenshooterPreferenceDialogRun(actions:readonly CustomAction[],mount:(dialog:GtkDialog)=>()=>void,icons:Readonly<Record<string,string>>={}):Promise<CustomAction[]>{
	const {dialog,getActions}=screenshooterPreferenceDialogNew(actions,icons);
	return new Promise(resolve=>{
		const unmount=mount(dialog);
		dialog.connect('response',()=>{const result=getActions();unmount();dialog.destroy();resolve(result);});
	});
}
