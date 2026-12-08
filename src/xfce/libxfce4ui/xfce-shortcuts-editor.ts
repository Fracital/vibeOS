// libxfce4ui 4.21.9 shortcuts editor, ported from
// libxfce4kbd-private/xfce-shortcuts-editor.c. Shared GTK accelerator and
// shortcut-dialog behavior is imported from the settings foundation.
// The editor itself owns only the table, conflict checks and accel map.
import {GtkBox} from '../../vgtk/widgets/box';
import {GtkFrame} from '../../vgtk/widgets/misc';
import {GtkScrolledWindow} from '../../vgtk/widgets/scrolledWindow';
import {GtkGrid} from '../../vgtk/widgets/grid';
import {GtkLabel} from '../../vgtk/widgets/label';
import {separateUlinePattern} from '../../vgtk/widgets/mnemonic';
import {GtkButton} from '../../vgtk/widgets/button';
import {GtkImage} from '../../vgtk/widgets/image';
import type {GtkDialog,GtkWindow} from '../../vgtk/widgets/window';
import type {GtkWidget} from '../../vgtk/widgets/widget';
import type {DesktopKeyboardGrab} from '../../vgtk/widgets/inputGrab';
import {gtkAcceleratorParse,gtkAcceleratorName,gtkAcceleratorGetLabel,acceleratorGetLabel} from '../../vgtk/widgets/gtkAccelerator';
import {XfceShortcutDialog} from './xfce-shortcut-dialog.view';
import {xfceMessageDialogNew,runXfceMessageDialog} from './xfce-dialogs.view';
import {GTK_RESPONSE_OK} from './xfce-dialogs';
import {warningDialogSpec} from './xfce-shortcuts';

// XfceGtkActionEntry, the fields the editor reads
export interface XfceShortcutsEntry {
	accelPath:string|null;
	menuItemLabelText:string;
	defaultAccelerator:string;
	// entry.callback != NULL: entries without one are not listed
	hasCallback?:boolean;
}
export interface XfceShortcutsEditorSection {sectionName:string|null;entries:readonly XfceShortcutsEntry[]}
// the GtkAccelMap calls the editor makes. A program whose accel map lives
// in its worker (xfdesktop-settings) answers foreachUnfiltered and
// changeEntry asynchronously; the editor awaits them inside the
// validate-shortcut handler, which the capture dialog already awaits.
export interface XfceShortcutsAccelMap {
	// gtk_accel_map_lookup_entry: undefined when the path has no entry
	lookupEntry(path:string):{key:number;mods:number}|undefined;
	// gtk_accel_map_foreach_unfiltered
	foreachUnfiltered(func:(path:string,key:number,mods:number,changed:boolean)=>void):void|Promise<void>;
	// gtk_accel_map_change_entry
	changeEntry(path:string,key:number,mods:number,replace:boolean):boolean|Promise<boolean>;
}
export interface XfceShortcutsEditorHost {
	// gtk_dialog_run of a transient dialog (ViewContext.mountTransient)
	mountTransient?(dialog:GtkDialog):()=>void;
	// gdk_seat_grab of the keyboard (ViewContext.keyboardGrab)
	keyboardGrab?:DesktopKeyboardGrab;
	// themed icon name to image URL, for a view that cannot look icons up
	// itself (the worker resolves them)
	iconSource?:(name:string,size:number)=>string|undefined;
	// g_warning from libxfce4kbd-private, for the host to print
	warning?:(domain:string,text:string)=>void;
	// gtk_widget_get_toplevel (editor), the warning dialogs' parent
	toplevel?:GtkWindow;
}

// gtk_accel_map for entries no accel group is connected to: an unknown path
// gets an entry, the same accelerator is "no change" (FALSE), anything else
// is stored and reported through changed(path, accelerator name)
export function simpleAccelMap(entries:Iterable<{path:string;accel:string}>,changed?:(path:string,accelerator:string)=>void):XfceShortcutsAccelMap&{entries:Map<string,{key:number;mods:number;changed:boolean}>}{
	const map=new Map<string,{key:number;mods:number;changed:boolean}>();
	for(const {path,accel} of entries)if(!map.has(path))map.set(path,{...gtkAcceleratorParse(accel),changed:false});
	return {
		entries:map,
		lookupEntry:path=>{const e=map.get(path);return e?{key:e.key,mods:e.mods}:undefined;},
		foreachUnfiltered:func=>{for(const [path,e] of map)func(path,e.key,e.mods,e.changed);},
		changeEntry:(path,key,mods)=>{
			const e=map.get(path);
			if(!e){map.set(path,{key,mods,changed:true});changed?.(path,gtkAcceleratorName(key,mods));return true;}
			if(e.key===key&&e.mods===mods){e.changed=true;return false;}
			e.key=key;e.mods=mods;e.changed=true;
			changed?.(path,gtkAcceleratorName(key,mods));
			return true;
		},
	};
}

// The editor uses the same libxfce4ui warning dialog as other ports.
export function xfceDialogShowWarning(host:XfceShortcutsEditorHost,secondary:string|null,primary:string):Promise<number>{
	if(!host.mountTransient)return Promise.reject(Error('xfce shortcuts editor: no transient dialog host'));
	const {dialog}=xfceMessageDialogNew(warningDialogSpec(primary,secondary??undefined),{parent:host.toplevel,iconSource:host.iconSource});
	return runXfceMessageDialog(dialog,host.mountTransient);
}

interface ShortcutInfo {inUse:boolean;mods:number;key:number;currentPath:string;otherPath:string|null;pathsWithOverlapAllowed:Set<string>|null}

// xfce-shortcuts-editor.c XfceShortcutsEditor
export class XfceShortcutsEditor extends GtkBox {
	private readonly arrays:XfceShortcutsEditorSection[];
	private readonly groupsWithOverlapAllowed:number[][]=[];
	readonly accelMap:XfceShortcutsAccelMap;
	private readonly host:XfceShortcutsEditorHost;
	// xfce_shortcuts_editor_new_array
	constructor(sections:readonly XfceShortcutsEditorSection[],accelMap:XfceShortcutsAccelMap,host:XfceShortcutsEditorHost={}){
		super({orientation:'vertical'});
		this.arrays=sections.map(s=>({sectionName:s.sectionName,entries:s.entries}));
		this.accelMap=accelMap;this.host=host;
		this.createContents();
		this.show();
	}
	// xfce_shortcuts_editor_add_overlap_group_array
	addOverlapGroup(sectionIndexes:readonly number[]):void{
		if(!sectionIndexes.length||sectionIndexes.some(i=>i<0||i>=this.arrays.length))return;
		this.groupsWithOverlapAllowed.unshift([...sectionIndexes]);
	}
	// xfce_shortcuts_editor_create_contents
	private createContents():void{
		const frame=new GtkFrame({'border-width':0,'shadow-type':'none',visible:true,hexpand:true,vexpand:true});
		Object.assign(frame.element.style,{flex:'1 1 auto',minHeight:'0',minWidth:'0',display:'flex',flexDirection:'column'});
		this.packStart(frame,true,true,0);
		const swin=new GtkScrolledWindow({'hscrollbar-policy':'never','vscrollbar-policy':'automatic',hexpand:true,vexpand:true,visible:true});
		Object.assign(swin.element.style,{flex:'1 1 auto',minHeight:'0',minWidth:'0'});
		frame.add(swin);
		const grid=new GtkGrid({'column-spacing':12,'row-spacing':6,'margin-top':6,'margin-start':12,'margin-end':16,visible:true});
		swin.add(grid);
		let row=0;
		this.arrays.forEach((section,arrayIdx)=>{
			// leave an empty row before each section
			if(arrayIdx!==0){grid.attach(new GtkLabel({label:'',visible:true}),0,row,2,1);row++;}
			if(section.sectionName){
				const label=new GtkLabel({label:'',vexpand:true,hexpand:true,halign:'start',visible:true});
				label.setMarkup('<b>'+section.sectionName+'</b>');
				grid.attach(label,0,row,1,1);row++;
			}
			for(const entry of section.entries){
				// entries that don't do something when activated, or have no accel path
				if(!entry.hasCallback)continue;
				if(!entry.accelPath)continue;
				const label=new GtkLabel({label:entry.menuItemLabelText,'use-underline':true,ellipsize:'end',hexpand:true,halign:'start','margin-start':10,visible:true});
				// gtk_label_get_text: the text without the mnemonic underscores
				const displayedLabel=separateUlinePattern(entry.menuItemLabelText).text;
				label.setProperty('tooltip-text',displayedLabel);
				grid.attach(label,0,row,1,1);
				const box=new GtkBox({orientation:'horizontal',spacing:4,visible:true});
				grid.attach(box,1,row,1,1);
				const box2=new GtkBox({orientation:'horizontal',spacing:0,visible:true});
				box.packStart(box2,true,true,0);
				box2.addCssClass('linked');
				const key=this.accelMap.lookupEntry(entry.accelPath)??{key:0,mods:0};
				const shortcutButton=new GtkButton({label:key.key>0?gtkAcceleratorGetLabel(key.key,key.mods):'...','tooltip-text':'The current shortcut. Click to edit...',visible:true});
				box2.packStart(shortcutButton,true,true,0);
				shortcutButton.connect('clicked',()=>void this.shortcutClicked(shortcutButton,entry,arrayIdx,displayedLabel));
				const clearButton=iconButton('edit-clear','Clear the shortcut',this.host.iconSource);
				box2.packEnd(clearButton,false,true,0);
				clearButton.connect('clicked',()=>this.shortcutClearClicked(shortcutButton,entry));
				const resetButton=iconButton('edit-undo','Restore the default shortcut',this.host.iconSource);
				box.packEnd(resetButton,false,false,0);
				resetButton.connect('clicked',()=>void this.shortcutResetClicked(resetButton,shortcutButton,entry,arrayIdx));
				row++;
			}
		});
	}
	// build_paths_with_overlap_allowed_set
	private buildPathsWithOverlapAllowedSet(changedSectionIndex:number):Set<string>|null{
		if(!this.groupsWithOverlapAllowed.length)return null;
		const sections=new Set<number>();
		for(const group of this.groupsWithOverlapAllowed){
			if(!group.includes(changedSectionIndex))continue;
			// no overlap within its own section
			for(const index of group)if(index!==changedSectionIndex)sections.add(index);
		}
		const paths=new Set<string>();
		this.arrays.forEach((section,i)=>{if(sections.has(i))for(const e of section.entries)if(e.accelPath!=null)paths.add(e.accelPath);});
		return paths;
	}
	// xfce_shortcuts_editor_shortcut_check over gtk_accel_map_foreach_unfiltered
	private async shortcutInUse(key:number,mods:number,currentPath:string,sectionIndex:number):Promise<ShortcutInfo>{
		const info:ShortcutInfo={inUse:false,mods,key,currentPath,otherPath:null,pathsWithOverlapAllowed:this.buildPathsWithOverlapAllowedSet(sectionIndex)};
		await this.accelMap.foreachUnfiltered((path,k,m)=>{
			if(info.inUse)return;
			info.inUse=info.mods===m&&info.key===k&&info.currentPath!==path&&!(info.pathsWithOverlapAllowed?.has(path)??false);
			if(info.inUse)info.otherPath=path;
		});
		return info;
	}
	// the warning for a shortcut another action holds: the part of its
	// path after the last slash
	private showInUse(otherPath:string):Promise<number>{
		const slash=otherPath.lastIndexOf('/');
		const command=slash<0?otherPath:otherPath.slice(slash+1);
		return xfceDialogShowWarning(this.host,"This keyboard shortcut is currently used by: '"+command+"'",'Keyboard shortcut already in use');
	}
	// xfce_shortcuts_editor_validate_shortcut
	private async validateShortcut(shortcut:string,entry:XfceShortcutsEntry,sectionIndex:number):Promise<boolean>{
		if(!shortcut.length)return false;
		const {key,mods}=gtkAcceleratorParse(shortcut);
		if(key===0)return false;
		const info=await this.shortcutInUse(key,mods,entry.accelPath!,sectionIndex);
		if(info.inUse){await this.showInUse(info.otherPath!).catch(()=>undefined);return false;}
		return await this.accelMap.changeEntry(entry.accelPath!,key,mods,true);
	}
	// xfce_shortcuts_editor_shortcut_clicked
	private async shortcutClicked(widget:GtkButton,entry:XfceShortcutsEntry,sectionIndex:number,displayedLabel:string):Promise<void>{
		const dialog=new XfceShortcutDialog('',displayedLabel,'',{
			label:acceleratorGetLabel,
			iconSource:this.host.iconSource,
			warning:this.host.warning,
			validate:shortcut=>this.validateShortcut(shortcut,entry,sectionIndex),
		});
		this.lastDialog=dialog;this.openDialog=dialog;
		try{
			if(!this.host.mountTransient)throw Error('xfce shortcuts editor: no transient dialog host');
			const response=await dialog.run(this.host.keyboardGrab,this.host.mountTransient,this.host.toplevel);
			if(response===GTK_RESPONSE_OK){
				const {key,mods}=gtkAcceleratorParse(dialog.getShortcut()??'');
				widget.setProperty('label',gtkAcceleratorGetLabel(key,mods));
			}
		}catch(error){console.warn('xfce shortcuts editor:',error);}
		finally{if(this.openDialog===dialog)this.openDialog=undefined;}
	}
	// gtk_dialog_response (CANCEL) for an open capture, as when the editor's
	// toplevel is destroyed under a running xfce_shortcut_dialog_run
	cancelCapture():void{this.openDialog?.dialog.response(-6);}
	private openDialog?:XfceShortcutDialog;
	// the dialog of the last click, for the page's test and focus code
	lastDialog?:XfceShortcutDialog;
	// xfce_shortcuts_editor_shortcut_clear_clicked
	// a synchronous accel map relabels at once, as the C does
	private shortcutClearClicked(shortcutButton:GtkButton,entry:XfceShortcutsEntry):void{
		const cleared=(changed:boolean)=>{if(changed)shortcutButton.setProperty('label','...');};
		const result=this.accelMap.changeEntry(entry.accelPath!,0,0,true);
		if(typeof result==='boolean')cleared(result);
		else void result.then(cleared,error=>console.warn('xfce shortcuts editor:',error));
	}
	// xfce_shortcuts_editor_shortcut_reset_clicked
	private async shortcutResetClicked(_widget:GtkWidget,shortcutButton:GtkButton,entry:XfceShortcutsEntry,sectionIndex:number):Promise<void>{
		const {key,mods}=gtkAcceleratorParse(entry.defaultAccelerator);
		const info=await this.shortcutInUse(key,mods,entry.accelPath!,sectionIndex);
		// an empty default accelerator is always available
		if(entry.defaultAccelerator!==''&&info.inUse)await this.showInUse(info.otherPath!).catch(error=>console.warn('xfce shortcuts editor:',error));
		else if(await this.accelMap.changeEntry(entry.accelPath!,key,mods,true))shortcutButton.setProperty('label',key>0?gtkAcceleratorGetLabel(key,mods):'...');
	}
}
// gtk_button_new_from_icon_name (icon, GTK_ICON_SIZE_BUTTON) with a tooltip
function iconButton(iconName:string,tooltip:string,iconSource?:(name:string,size:number)=>string|undefined):GtkButton{
	const button=new GtkButton({'tooltip-text':tooltip,visible:true});
	const src=iconSource?.(iconName,16);
	button.setImage(new GtkImage({'icon-name':iconName,'icon-size':'button',visible:true,...(src?{src}:{})}));
	return button;
}

// the plain form callers feed from their action entries and accel map:
// sections of {path, label, defaultAccel, currentAccel} and a change callback
export interface XfceShortcutsPlainEntry {path:string|null;label:string;defaultAccel:string;currentAccel?:string;hasCallback?:boolean}
export function xfceShortcutsEditorNew(sections:readonly {name:string|null;entries:readonly XfceShortcutsPlainEntry[]}[],
	options:{accelMap?:XfceShortcutsAccelMap;changed?:(path:string,accelerator:string)=>void;host?:XfceShortcutsEditorHost}={}):XfceShortcutsEditor{
	const accelMap=options.accelMap??simpleAccelMap(sections.flatMap(s=>s.entries).filter(e=>e.path).map(e=>({path:e.path!,accel:e.currentAccel??e.defaultAccel})),options.changed);
	return new XfceShortcutsEditor(sections.map(s=>({sectionName:s.name,entries:s.entries.map(e=>({accelPath:e.path,menuItemLabelText:e.label,defaultAccelerator:e.defaultAccel,hasCallback:e.hasCallback??true}))})),accelMap,options.host);
}
