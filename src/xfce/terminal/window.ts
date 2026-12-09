// xfce4-terminal 1.2.0 (bcc92696) terminal/terminal-window.c and
// terminal-window.h: the realm-free half (action_entries[], accelerators,
// the closed-tab stack, menu models and the index and confirmation math).
// window.view.ts holds the widgets; app.ts reads actionEntries for the
// accel map (xfce_gtk_accel_map_add_entries runs before the map file load).
// Copyright (c) 2004-2008 os-cillation e.K. Written by Benedikt Meurer.
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Also translated here, because terminal-window.c calls them for every
// action entry: libxfce4ui 4.21.9 xfce_gtk_accel_map_add_entries,
// xfce_gtk_handle_tab_accels / xfce_gtk_execute_tab_accel (as tabAccelPath),
// and the GTK 3 parts the window depends on: gtk_accelerator_parse,
// the accelerator label of gtk_accel_label and key hash matching
// (gtkkeyhash.c, consumed Shift for shifted symbols).

export const CONFIRMED_NONE=0,CONFIRMED_CLOSE_TAB=1,CONFIRMED_CLOSE_WINDOW=2;
export type ConfirmResult=typeof CONFIRMED_NONE|typeof CONFIRMED_CLOSE_TAB|typeof CONFIRMED_CLOSE_WINDOW;

// TerminalZoomLevel (terminal-options.h)
export const ZOOM_LEVEL_MINIMUM=-7,ZOOM_LEVEL_MAXIMUM=7,ZOOM_LEVEL_DEFAULT=0;
// TerminalVisibility (terminal-options.h)
export const VISIBILITY_DEFAULT=0,VISIBILITY_SHOW=1,VISIBILITY_HIDE=2;

// MenuSections (terminal-window.h)
export const MENU_SECTION_ZOOM=1<<0,MENU_SECTION_SIGNAL=1<<1,MENU_SECTION_COPY=1<<2,MENU_SECTION_PASTE=1<<3,MENU_SECTION_VIEW=1<<4;

// signal_names[]: index is the signal number, 0 unused
export const signalNames:readonly (string|null)[]=[
	null,
	'HUP','INT','QUIT','ILL','TRAP','ABRT','BUS','FPE','KILL','USR1','SEGV','USR2','PIPE','ALRM','TERM',
	'STKFLT','CHLD','CONT','STOP','TSTP','TTIN','TTOU','URG','XCPU','XFSZ','VTALRM','PROF','INCH','IO',
	'PWR','SYS',
];

export type MenuItemType='menu-item'|'image-menu-item'|'check-menu-item';
// XfceGtkActionEntry. callback keeps the C function name; the view maps
// it to a method (terminal_window_action_do_nothing returns false).
export interface ActionEntry {
	name:string;accelPath:string;defaultAccelerator:string;type:MenuItemType;
	label:string;tooltip:string|null;icon:string|null;callback:string|null;
}
const entry=(name:string,accel:string,type:MenuItemType,label:string,tooltip:string|null,icon:string|null,callback:string|null):ActionEntry=>
	({name,accelPath:'<Actions>/terminal-window/'+name,defaultAccelerator:accel,type,label,tooltip,icon,callback});
const M='menu-item',I='image-menu-item',C='check-menu-item';

// action_entries[], same order (TerminalWindowAction is the index)
export const actionEntries:readonly ActionEntry[]=[
	entry('file-menu','',M,'_File',null,null,null),
	entry('new-tab','<control><shift>t',I,'Open _Tab','Open a new terminal tab','tab-new','terminal_window_action_new_tab'),
	entry('new-window','<control><shift>n',I,'Open T_erminal','Open a new terminal window','window-new','terminal_window_action_new_window'),
	entry('open-folder','',I,'_Open File Manager Here','Open the current directory','folder-open','terminal_window_action_open_folder'),
	entry('undo-close-tab','<control><shift>d',I,'_Undo Close Tab',null,'document-revert','terminal_window_action_undo_close_tab'),
	entry('detach-tab','',M,'_Detach Tab',null,null,'terminal_window_action_detach_tab'),
	entry('close-tab','<control><shift>w',I,'Close T_ab',null,'window-close','terminal_window_action_close_tab'),
	entry('close-other-tabs','',I,'Close Other Ta_bs',null,'edit-clear','terminal_window_action_close_other_tabs'),
	entry('close-window','<control><shift>q',I,'Close _Window',null,'application-exit','terminal_window_action_close_window'),
	entry('edit-menu','',M,'_Edit',null,null,null),
	entry('copy','<control><shift>c',I,'_Copy','Copy to clipboard','edit-copy','terminal_window_action_copy'),
	entry('copy-html','',I,'Copy as _HTML','Copy to clipboard as HTML','edit-copy','terminal_window_action_copy_html'),
	entry('paste','<control><shift>v',I,'_Paste','Paste from clipboard','edit-paste','terminal_window_action_paste'),
	entry('paste-alt','<control><shift>Insert',I,'_Paste Alt',null,'edit-paste-alt','terminal_window_action_paste'),
	entry('paste-selection','',M,'Paste _Selection',null,null,'terminal_window_action_paste_selection'),
	entry('paste-selection-alt','',M,'Paste _Selection Alt',null,null,'terminal_window_action_paste_selection'),
	entry('select-all','<control><shift>a',I,'Select _All',null,'edit-select-all','terminal_window_action_select_all'),
	entry('copy-input','',M,'Copy _Input To All Tabs...',null,null,'terminal_window_action_copy_input'),
	entry('preferences','',I,'Pr_eferences...','Open the preferences dialog','preferences-system','terminal_window_action_prefs'),
	entry('view-menu','',M,'_View',null,null,null),
	entry('zoom-in','<control>plus',I,'Zoom _In','Zoom in with larger font','zoom-in','terminal_window_action_zoom_in'),
	entry('zoom-in-alt','<control>KP_Add',I,'Zoom In Alt',null,'zoom-in-alt','terminal_window_action_zoom_in'),
	entry('zoom-out','<control>minus',I,'Zoom _Out','Zoom out with smaller font','zoom-out','terminal_window_action_zoom_out'),
	entry('zoom-out-alt','<control>KP_Subtract',I,'Zoom Out Alt',null,'zoom-out-alt','terminal_window_action_zoom_out'),
	entry('zoom-reset','<control>0',I,'_Normal Size','Zoom to default size','zoom-original','terminal_window_action_zoom_reset'),
	entry('zoom-reset-alt','<control>KP_0',I,'_Normal Size Alt',null,'zoom-original-alt','terminal_window_action_zoom_reset'),
	entry('terminal-menu','',M,'_Terminal',null,null,null),
	entry('set-title','<control><shift>s',M,'_Set Title...',null,null,'terminal_window_action_set_title'),
	entry('set-title-color','',M,'Set Title Co_lor...',null,null,'terminal_window_action_set_title_color'),
	entry('search','<control><shift>f',I,'_Find...','Search terminal contents','edit-find','terminal_window_action_search'),
	entry('search-next','',M,'Find Ne_xt',null,null,'terminal_window_action_search_next'),
	entry('search-prev','',M,'Find Pre_vious',null,null,'terminal_window_action_search_prev'),
	entry('save-contents','',I,'Sa_ve Contents...',null,'document-save-as','terminal_window_action_save_contents'),
	entry('reset','',M,'_Reset',null,null,'terminal_window_action_reset'),
	entry('reset-and-clear','',M,'_Clear Scrollback and Reset',null,null,'terminal_window_action_reset_and_clear'),
	entry('tabs-menu','',M,'T_abs',null,null,null),
	entry('prev-tab','<control>Page_Up',I,'_Previous Tab','Switch to previous tab','go-previous','terminal_window_action_prev_tab'),
	entry('next-tab','<control>Page_Down',I,'_Next Tab','Switch to next tab','go-next','terminal_window_action_next_tab'),
	entry('last-active-tab','',M,'Last _Active Tab','Switch to last active tab',null,'terminal_window_action_last_active_tab'),
	entry('move-tab-left','<control><shift>Page_Up',M,'Move Tab _Left',null,null,'terminal_window_action_move_tab_left'),
	entry('move-tab-right','<control><shift>Page_Down',M,'Move Tab _Right',null,null,'terminal_window_action_move_tab_right'),
	entry('help-menu','',M,'_Help',null,null,null),
	entry('contents','F1',I,'_Contents','Display help contents','help-browser','terminal_window_action_contents'),
	entry('about','',I,'_About',null,'help-about','terminal_window_action_about'),
	entry('zoom-menu','',M,'_Zoom',null,null,null),
	entry('toggle-menubar','F10',M,'Show Menubar Temporarily','',null,'terminal_window_action_toggle_menubar'),
	entry('show-menubar','',C,'Show _Menubar','Show/hide the menubar',null,'terminal_window_action_show_menubar'),
	entry('show-toolbar','',C,'Show _Toolbar','Show/hide the toolbar',null,'terminal_window_action_toggle_toolbar'),
	entry('show-borders','',C,'Show Window _Borders','Show/hide the window decorations',null,'terminal_window_action_toggle_borders'),
	entry('fullscreen','F11',C,'_Fullscreen','Toggle fullscreen mode','view-fullscreen','terminal_window_action_fullscreen'),
	entry('read-only','',C,'_Read-Only','Toggle read-only mode',null,'terminal_window_action_readonly'),
	entry('scroll-on-output','',C,'Scroll on _Output','Toggle scroll on output',null,'terminal_window_action_scroll_on_output'),
	...Array.from({length:9},(_,i)=>entry('goto-tab-'+(i+1),'<Alt>'+(i+1),C,'Go to Tab '+(i+1),null,null,'terminal_window_action_do_nothing')),
];
export type ActionName=string;

// get_action_entry (xfce_gtk_get_action_entry_by_id), by name instead of enum id
export function getActionEntry(name:ActionName):ActionEntry{
	const found=actionEntries.find(e=>e.name===name);
	if(!found)throw Error('Unknown terminal window action: '+name);
	return found;
}

// GdkModifierType bits used by GTK accelerators
export const SHIFT_MASK=1<<0,LOCK_MASK=1<<1,CONTROL_MASK=1<<2,MOD1_MASK=1<<3,SUPER_MASK=1<<26,HYPER_MASK=1<<27,META_MASK=1<<28;
// gtk_accelerator_get_default_mod_mask
export const DEFAULT_MOD_MASK=SHIFT_MASK|CONTROL_MASK|MOD1_MASK|SUPER_MASK|HYPER_MASK|META_MASK;
export interface AccelKey {key:string;mods:number}

const symbolNames:Record<string,string>={
	' ':'space','!':'exclam','"':'quotedbl','#':'numbersign','$':'dollar','%':'percent','&':'ampersand',"'":'apostrophe',
	'(':'parenleft',')':'parenright','*':'asterisk','+':'plus',',':'comma','-':'minus','.':'period','/':'slash',
	':':'colon',';':'semicolon','<':'less','=':'equal','>':'greater','?':'question','@':'at','[':'bracketleft',
	'\\':'backslash',']':'bracketright','^':'asciicircum','_':'underscore','`':'grave','{':'braceleft','|':'bar',
	'}':'braceright','~':'asciitilde',
};
const symbolChars:Record<string,string>=Object.fromEntries(Object.entries(symbolNames).map(([c,n])=>[n,c]));
const keypadChars:Record<string,string>={KP_Add:'+',KP_Subtract:'-',KP_Multiply:'*',KP_Divide:'/',KP_Decimal:'.',KP_Separator:',',KP_Equal:'=',KP_Space:' '};
for(let i=0;i<10;i++)keypadChars['KP_'+i]=String(i);

// gdk_keyval_from_name followed by gdk_keyval_to_lower, on names: one
// canonical spelling per keyval so accelerators and events compare.
function canonicalKey(name:string):string{
	if(/^[A-Za-z]$/.test(name))return name.toLowerCase();
	if(name==='Prior')return 'Page_Up';
	if(name==='Next')return 'Page_Down';
	if(name==='KP_Prior')return 'KP_Page_Up';
	if(name==='KP_Next')return 'KP_Page_Down';
	return name;
}

// gtk_accelerator_parse: an invalid string gives keyval 0 (here key '')
export function parseAccelerator(accelerator:string|null|undefined):AccelKey{
	let rest=accelerator??'',mods=0;
	const names:Record<string,number>={shift:SHIFT_MASK,control:CONTROL_MASK,ctrl:CONTROL_MASK,ctl:CONTROL_MASK,primary:CONTROL_MASK,
		alt:MOD1_MASK,mod1:MOD1_MASK,super:SUPER_MASK,hyper:HYPER_MASK,meta:META_MASK,release:0,
		mod2:1<<4,mod3:1<<5,mod4:1<<6,mod5:1<<7};
	for(;;){
		const m=/^<([A-Za-z0-9]+)>/.exec(rest);if(!m)break;
		const bit=names[m[1].toLowerCase()];
		if(bit===undefined)return {key:'',mods:0};
		mods|=bit;rest=rest.slice(m[0].length);
	}
	if(!rest)return {key:'',mods:0};
	if(rest.length!==1&&!/^[A-Za-z0-9_]+$/.test(rest))return {key:'',mods:0};
	return {key:canonicalKey(symbolNames[rest]??rest),mods};
}

// gtk_accelerator_name, used when the view reports a changed accel
export function acceleratorName(key:AccelKey):string{
	if(!key.key)return '';
	let s='';
	if(key.mods&SHIFT_MASK)s+='<Shift>';
	if(key.mods&CONTROL_MASK)s+='<Primary>';
	if(key.mods&MOD1_MASK)s+='<Alt>';
	if(key.mods&SUPER_MASK)s+='<Super>';
	if(key.mods&HYPER_MASK)s+='<Hyper>';
	if(key.mods&META_MASK)s+='<Meta>';
	return s+key.key;
}

// _gtk_accel_label_class_get_accelerator_label: Shift, Ctrl, Alt, Super,
// Hyper, Meta; then the keyval's character in upper case when it has a
// graphic one, otherwise its name with underscores as spaces.
export function acceleratorLabel(key:AccelKey):string{
	if(!key.key)return '';
	const parts:string[]=[];
	if(key.mods&SHIFT_MASK)parts.push('Shift');
	if(key.mods&CONTROL_MASK)parts.push('Ctrl');
	if(key.mods&MOD1_MASK)parts.push('Alt');
	if(key.mods&SUPER_MASK)parts.push('Super');
	if(key.mods&HYPER_MASK)parts.push('Hyper');
	if(key.mods&META_MASK)parts.push('Meta');
	const ch=key.key.length===1?key.key:symbolChars[key.key]??keypadChars[key.key];
	let label:string;
	if(ch===' ')label='Space';
	else if(ch==='\\')label='Backslash';
	else if(ch!==undefined)label=ch.toUpperCase();
	else label=key.key.replace(/_/g,' ');
	parts.push(label);
	return parts.join('+');
}

export interface KeyEventLike {key:string;code?:string;location?:number;shiftKey?:boolean;ctrlKey?:boolean;altKey?:boolean;metaKey?:boolean;isComposing?:boolean}
const domNamed:Record<string,string>={
	Enter:'Return',Tab:'Tab',Escape:'Escape',Backspace:'BackSpace',Delete:'Delete',Insert:'Insert',Home:'Home',End:'End',
	PageUp:'Page_Up',PageDown:'Page_Down',ArrowUp:'Up',ArrowDown:'Down',ArrowLeft:'Left',ArrowRight:'Right',
	ContextMenu:'Menu',Pause:'Pause',PrintScreen:'Print',ScrollLock:'Scroll_Lock',Clear:'Begin',
};
const domKeypad:Record<string,string>={NumpadAdd:'KP_Add',NumpadSubtract:'KP_Subtract',NumpadMultiply:'KP_Multiply',
	NumpadDivide:'KP_Divide',NumpadDecimal:'KP_Decimal',NumpadEnter:'KP_Enter',NumpadEqual:'KP_Equal',NumpadComma:'KP_Separator'};
const modifierKeys=new Set(['Alt','AltGraph','CapsLock','Control','Fn','FnLock','Hyper','Meta','NumLock','ScrollLock','Shift','Super','Symbol','SymbolLock','OS','Dead','Unidentified','Process']);

// The GDK keyval name of a DOM key event (gdk_keymap_translate_keyboard_state)
// and whether the layout consumed Shift to produce it.
export function eventKeyval(event:KeyEventLike):{key:string;consumedShift:boolean}|undefined{
	if(event.isComposing||modifierKeys.has(event.key))return undefined;
	const code=event.code??'';
	if(code.startsWith('Numpad')){
		if(/^Numpad\d$/.test(code)&&/^\d$/.test(event.key))return {key:'KP_'+event.key,consumedShift:false};
		const kp=domKeypad[code];if(kp)return {key:kp,consumedShift:false};
		const named=domNamed[event.key];if(named)return {key:'KP_'+named,consumedShift:false};
	}
	if(event.key==='Tab'&&event.shiftKey)return {key:'ISO_Left_Tab',consumedShift:false};
	const named=domNamed[event.key];if(named)return {key:named,consumedShift:false};
	if(/^F\d{1,2}$/.test(event.key))return {key:event.key,consumedShift:false};
	if(Array.from(event.key).length!==1)return undefined;
	if(/^[A-Za-z]$/.test(event.key))return {key:event.key.toLowerCase(),consumedShift:false};
	const symbol=symbolNames[event.key];
	return {key:symbol??event.key,consumedShift:Boolean(event.shiftKey)&&event.key!==' '};
}

export function eventModifiers(event:{shiftKey?:boolean;ctrlKey?:boolean;altKey?:boolean;metaKey?:boolean}):number{
	return (event.shiftKey?SHIFT_MASK:0)|(event.ctrlKey?CONTROL_MASK:0)|(event.altKey?MOD1_MASK:0)|(event.metaKey?SUPER_MASK:0);
}

// gtkkeyhash.c _gtk_key_hash_lookup for one accelerator
export function accelMatches(event:KeyEventLike,accel:AccelKey):boolean{
	if(!accel.key)return false;
	const ev=eventKeyval(event);if(!ev)return false;
	if(ev.key!==accel.key&&!(ev.key==='ISO_Left_Tab'&&accel.key==='Tab'&&accel.mods&SHIFT_MASK))return false;
	const consumed=ev.consumedShift?SHIFT_MASK:0;
	return ((eventModifiers(event)&~consumed)&DEFAULT_MOD_MASK)===((accel.mods&~consumed)&DEFAULT_MOD_MASK);
}

// GtkAccelMap entries for <Actions>/terminal-window/*. Unknown paths have no entry.
export class AccelMap {
	private readonly entries=new Map<string,AccelKey>();
	private readonly listeners=new Set<()=>void>();
	lookupEntry(path:string):AccelKey|undefined{return this.entries.get(path);}
	addEntry(path:string,key:AccelKey):void{this.entries.set(path,{...key});}
	changeEntry(path:string,key:AccelKey):void{this.entries.set(path,{...key});this.changed();}
	// gtk_accel_map_load of the file the worker read; later lines win
	load(map:Readonly<Record<string,string>>):void{
		for(const [path,accel] of Object.entries(map))this.entries.set(path,parseAccelerator(accel));
		this.changed();
	}
	connect(listener:()=>void):()=>void{this.listeners.add(listener);return ()=>{this.listeners.delete(listener);};}
	private changed():void{for(const l of [...this.listeners])l();}
}

// xfce_gtk_accel_map_add_entries
export function accelMapAddEntries(map:AccelMap,entries:readonly ActionEntry[]=actionEntries):void{
	for(const e of entries){
		if(!e.accelPath)continue;
		if(!map.lookupEntry(e.accelPath))map.addEntry(e.accelPath,parseAccelerator(e.defaultAccelerator));
	}
}

// xfce_gtk_accel_group_connect_action_entries: the entries an accel group
// activates, in table order (entries without a callback are not connected)
export function connectedEntries(entries:readonly ActionEntry[]=actionEntries):ActionEntry[]{
	return entries.filter(e=>e.accelPath&&e.callback);
}

// gtk_accel_group_activate over the connected entries: every match in
// order until a callback returns TRUE (the go-to entries return FALSE so
// the go-to radio actions bound to the same keys run next).
export function matchingEntries(map:AccelMap,event:KeyEventLike,entries:readonly ActionEntry[]=actionEntries):ActionEntry[]{
	return connectedEntries(entries).filter(e=>{const key=map.lookupEntry(e.accelPath);return !!key&&accelMatches(event,key);});
}

// xfce_gtk_handle_tab_accels: GTK keeps Tab for focus moves, so the window
// looks up a Tab accelerator itself and runs xfce_gtk_execute_tab_accel.
export function tabAccelPath(map:AccelMap,event:KeyEventLike,entries:readonly ActionEntry[]=actionEntries):string|undefined{
	const ev=eventKeyval(event);
	if(!ev||(ev.key!=='Tab'&&ev.key!=='ISO_Left_Tab'))return undefined;
	const found=connectedEntries(entries).find(e=>{const key=map.lookupEntry(e.accelPath);return !!key&&accelMatches(event,key);});
	return found?.accelPath;
}

// gtk_menu_item_new_with_mnemonic label text without the underline marker
export function stripMnemonic(label:string):string{return label.replace(/_(_?)/g,(_m,u:string)=>u?'_':'');}
// the mnemonic character, lower case, or undefined
export function mnemonicKey(label:string):string|undefined{
	const m=/(?:^|[^_])_([^_])/.exec(label);return m?m[1].toLowerCase():undefined;
}
// terminal_window_update_mnemonic_modifier: GDK_MOD1_MASK, or every
// modifier (no key press can carry all of them) when mnemonics are off
export function mnemonicModifier(noMnemonics:boolean):number{return noMnemonics?0x5c001fff&~(1<<30):MOD1_MASK;}

// TerminalTabAttr as terminal_window_do_close_tab stores it
export interface ClosedTab {
	active:boolean;position:number;directory:string|null;title:string|null;
	colorText:string|null;colorBg:string|null;colorTitle:string|null;
}
// closed_tabs_list (GQueue: push tail, pop tail)
export class ClosedTabs {
	private readonly queue:ClosedTab[]=[];
	isEmpty():boolean{return this.queue.length===0;}
	get length():number{return this.queue.length;}
	pushTail(tab:ClosedTab):void{this.queue.push({...tab});}
	popTail():ClosedTab|undefined{return this.queue.pop();}
}
const isString=(s:string|null|undefined):s is string=>s!=null&&s!=='';
// terminal_window_do_close_tab, the TerminalTabAttr part
export function closedTabAttr(active:boolean,position:number,directory:string|null,customTitle:string|null,
	fg:string|null,bg:string|null,titleColor:string|null):ClosedTab{
	return {active,position,directory,title:isString(customTitle)?customTitle:null,
		colorText:isString(fg)?fg:null,colorBg:isString(bg)?bg:null,colorTitle:isString(titleColor)?titleColor:null};
}

export type ConfirmDialog={title:string;message:string;closeTab:boolean;closeWindow:boolean};
// terminal_window_confirm_close up to gtk_dialog_run: either a decision
// without asking, or the dialog to show. screen is null for the window.
export function confirmClose(confirm:boolean,closingTab:boolean,nTabs:number,foreground:readonly boolean[],tabIndex=-1):ConfirmResult|ConfirmDialog{
	if(!confirm)return closingTab?CONFIRMED_CLOSE_TAB:CONFIRMED_CLOSE_WINDOW;
	let running=false;
	for(let i=0;i<nTabs;++i)if((!closingTab||i===tabIndex)&&foreground[i]){running=true;break;}
	if((closingTab||nTabs<2)&&!running)return closingTab?CONFIRMED_CLOSE_TAB:CONFIRMED_CLOSE_WINDOW;
	let title:string,message:string;
	if(!closingTab&&nTabs>1){
		message=running?'There are still processes running in some tabs.\nClosing this window will kill all of them.'
			:'This window has '+nTabs+' tabs open. Closing this window\nwill also close all its tabs.';
		title='Close all tabs?';
	}else if(closingTab){
		message='There is still a process running.\nClosing this tab will kill it.';title='Close tab?';
	}else{
		message='There is still a process running.\nClosing this window will kill it.';title='Close window?';
	}
	return {title,message,closeTab:closingTab||nTabs>1,closeWindow:!closingTab};
}
// GTK_RESPONSE_YES -8, GTK_RESPONSE_CLOSE -7, else CONFIRMED_NONE
export function confirmResponse(response:number):ConfirmResult{
	return response===-8?CONFIRMED_CLOSE_WINDOW:response===-7?CONFIRMED_CLOSE_TAB:CONFIRMED_NONE;
}

// terminal_window_can_go_left / terminal_window_can_go_right
export function canGoLeft(cycle:boolean,nPages:number,page:number):boolean{return (cycle&&nPages>1)||page>0;}
export function canGoRight(cycle:boolean,nPages:number,page:number):boolean{return (cycle&&nPages>1)||page<nPages-1;}
// terminal_window_switch_tab: C remainder, then gtk_notebook_set_current_page
// where a negative page means the last one
export function switchTabTarget(page:number,nPages:number,left:boolean):number{
	const target=(left?page-1:page+1)%nPages;
	return target<0?nPages-1:target;
}
// terminal_window_move_tab
export function moveTabTarget(page:number,nPages:number,left:boolean):number{
	const last=nPages-1;
	return left?(page===0?last:page-1):(page===last?0:page+1);
}
// terminal_window_notebook_show_tabs
export function showTabs(nPages:number,alwaysShow:boolean):boolean{return nPages<2?alwaysShow:true;}
// terminal_window_add: misc-new-tab-adjacent inserts after the active tab
export function newTabPosition(adjacent:boolean,activePage:number):number{return adjacent?activePage+1:-1;}
// terminal_window_get_working_directory
export function workingDirectory(useDefault:boolean,defaultDir:string|null,activeDir:string|null|undefined):string|null{
	if(useDefault&&defaultDir!=null&&defaultDir!=='')return defaultDir;
	return activeDir??null;
}
// terminal_window_new: misc-*-default unless the option says show or hide
export function visibilityValue(option:number,preference:boolean):boolean{
	return option!==VISIBILITY_DEFAULT?option===VISIBILITY_SHOW:preference;
}
// terminal_window_notebook_drag_data_received: insert before the first tab
// whose label centre is right of the drop point
export function dropPosition(x:number,labels:readonly {x:number;width:number}[]):number{
	let i=0;
	for(;i<labels.length;i++)if(x<labels[i].x+Math.trunc(labels[i].width/2))break;
	return i;
}
export type ScrollDirection='up'|'down'|'left'|'right'|'smooth';
// a DOM wheel event as the GdkScrollDirection Broadway delivers (discrete
// UP/DOWN/LEFT/RIGHT, vertical first), smooth when both deltas are zero
export function scrollDirection(deltaX:number,deltaY:number):ScrollDirection{
	return deltaY<0?'up':deltaY>0?'down':deltaX<0?'left':deltaX>0?'right':'smooth';
}
// xfce_notebook_scroll_event (libxfce4ui 4.21.9; terminal-window.c uses
// XfceNotebook for libxfce4ui >= 4.21.1 instead of its own scroll handler).
// null propagates the event; 'stop' handles it without a page change.
export function notebookScroll(mods:number,direction:ScrollDirection,deltaX:number,deltaY:number,tabPos:number):'next'|'prev'|'stop'|null{
	if((mods&DEFAULT_MOD_MASK)!==0)return null;
	if(direction==='right'||direction==='down')return 'next';
	if(direction==='left'||direction==='up')return 'prev';
	// GTK_POS_LEFT 0, GTK_POS_RIGHT 1 follow the vertical delta
	const delta=tabPos===0||tabPos===1?deltaY:deltaX;
	return delta>0?'next':delta<0?'prev':'stop';
}
// terminal_window_scroll_event
export function scrollZoom(mouseWheelZoom:boolean,mods:number,direction:ScrollDirection):'in'|'out'|null{
	if(!mouseWheelZoom||(mods&DEFAULT_MOD_MASK)!==(SHIFT_MASK|CONTROL_MASK))return null;
	return direction==='up'?'in':direction==='down'?'out':null;
}
// terminal_window_action_zoom_in / _out / _reset: the new level, or null
export function zoomIn(zoom:number):number|null{return zoom<ZOOM_LEVEL_MAXIMUM?zoom+1:null;}
export function zoomOut(zoom:number):number|null{return zoom>ZOOM_LEVEL_MINIMUM?zoom-1:null;}
export function zoomReset(zoom:number):number|null{return zoom!==ZOOM_LEVEL_DEFAULT?ZOOM_LEVEL_DEFAULT:null;}

// Menu models: the items terminal_window_update_*_menu and
// terminal_window_menu_add_section append, with their sensitivity.
export type MenuNode=
	|{kind:'action';name:ActionName;sensitive:boolean}
	|{kind:'toggle';name:ActionName;active:boolean;sensitive:boolean}
	|{kind:'separator'}
	|{kind:'submenu';label:string;items:MenuNode[]}
	|{kind:'encoding'}
	|{kind:'signal';signal:number;label:string}
	|{kind:'goto';index:number;label:string;sensitive:boolean;active:boolean;accelPath:string|null};
export interface WindowMenuState {
	nPages:number;page:number;closedTabs:boolean;lastActive:boolean;cycleTabs:boolean;
	hasSelection:boolean;inputEnabled:boolean;scrollOnOutput:boolean;canSearch:boolean;zoom:number;
	menubarVisible:boolean;toolbarVisible:boolean;decorated:boolean;fullscreen:boolean;titles:readonly string[];
}
const act=(name:ActionName,sensitive=true):MenuNode=>({kind:'action',name,sensitive});
const tog=(name:ActionName,active:boolean):MenuNode=>({kind:'toggle',name,active,sensitive:true});
const sep:MenuNode={kind:'separator'};
// terminal_window_menu_add_section
export function menuSection(s:WindowMenuState,sections:number,asSubmenu:boolean):MenuNode[]{
	const out:MenuNode[]=[];
	const part=(label:string,items:MenuNode[])=>{
		if(asSubmenu)out.push({kind:'submenu',label,items});else out.push(...items);
		out.push(sep);
	};
	if(sections&MENU_SECTION_SIGNAL){
		const items:MenuNode[]=[];
		// n_signal_names is 31: SYS (31) is never offered
		for(let i=1;i<31;i++)items.push({kind:'signal',signal:i,label:i+' - '+signalNames[i]});
		part('Send Signal',items);
	}
	if(sections&MENU_SECTION_ZOOM)part('Zoom',[act('zoom-in',s.zoom!==ZOOM_LEVEL_MAXIMUM),act('zoom-out',s.zoom!==ZOOM_LEVEL_MINIMUM),act('zoom-reset')]);
	if(sections&MENU_SECTION_COPY)part('Copy',[act('copy',s.hasSelection),act('copy-html',s.hasSelection)]);
	if(sections&MENU_SECTION_PASTE)part('Paste',[act('paste',s.inputEnabled),act('paste-selection',s.inputEnabled)]);
	if(sections&MENU_SECTION_VIEW)part('View Options',[tog('show-menubar',s.menubarVisible),tog('show-toolbar',s.toolbarVisible),tog('show-borders',s.decorated),tog('fullscreen',s.fullscreen)]);
	return out;
}
// terminal_window_update_file_menu
export function fileMenu(s:WindowMenuState):MenuNode[]{
	return [act('new-tab'),act('new-window'),act('open-folder'),act('undo-close-tab',s.closedTabs),sep,
		act('detach-tab',s.nPages>1),sep,act('close-tab'),act('close-other-tabs',s.nPages>1),act('close-window')];
}
// terminal_window_update_edit_menu
export function editMenu(s:WindowMenuState):MenuNode[]{
	return [...menuSection(s,MENU_SECTION_COPY|MENU_SECTION_PASTE,false),act('select-all'),sep,act('copy-input'),sep,act('preferences')];
}
// terminal_window_update_view_menu
export function viewMenu(s:WindowMenuState):MenuNode[]{
	const items=[...menuSection(s,MENU_SECTION_VIEW,false),...menuSection(s,MENU_SECTION_ZOOM,false)];
	if(items.at(-1)?.kind==='separator')items.pop();
	return items;
}
// terminal_window_update_terminal_menu
export function terminalMenu(s:WindowMenuState):MenuNode[]{
	return [act('set-title'),act('set-title-color'),sep,act('search'),act('search-next',s.canSearch),act('search-prev',s.canSearch),sep,
		{kind:'encoding'},sep,tog('read-only',!s.inputEnabled),tog('scroll-on-output',s.scrollOnOutput),sep,act('save-contents'),sep,
		...menuSection(s,MENU_SECTION_SIGNAL,true),act('reset'),act('reset-and-clear')];
}
// terminal_window_update_tabs_menu; accelPaths maps goto-tab-N paths that
// have a non-empty accel in the map (gtk_action_set_accel_path)
export function tabsMenu(s:WindowMenuState,hasAccel:(path:string)=>boolean=()=>true):MenuNode[]{
	const left=canGoLeft(s.cycleTabs,s.nPages,s.page),right=canGoRight(s.cycleTabs,s.nPages,s.page);
	const items:MenuNode[]=[act('prev-tab',left),act('next-tab',right),act('last-active-tab',s.lastActive),sep,
		act('move-tab-left',left),act('move-tab-right',right)];
	if(s.nPages>0)items.push(sep);
	for(let n=0;n<s.nPages;n++){
		const path='<Actions>/terminal-window/goto-tab-'+(n+1);
		// gtk_radio_action_set_current_value only runs with more than one page;
		// a lone radio action stays active as the first of its group
		items.push({kind:'goto',index:n,label:s.titles[n]??'',sensitive:s.nPages>1,active:s.nPages>1?n===s.page:n===0,accelPath:hasAccel(path)?path:null});
	}
	return items;
}
// terminal_window_update_help_menu
export function helpMenu():MenuNode[]{return [act('contents'),act('about')];}
// terminal_window_get_context_menu (accel labels are hidden by the view)
export function contextMenu(s:WindowMenuState):MenuNode[]{
	return [act('new-tab'),act('new-window'),act('open-folder'),sep,
		...menuSection(s,MENU_SECTION_COPY|MENU_SECTION_PASTE,false),
		tog('show-menubar',s.menubarVisible),tog('fullscreen',s.fullscreen),tog('read-only',!s.inputEnabled),sep,
		...menuSection(s,MENU_SECTION_ZOOM|MENU_SECTION_SIGNAL,true),
		act('save-contents'),sep,act('preferences')];
}
// terminal_window_init toolbar: entries and separators in insertion order;
// 'expand' is the undrawn expanding separator at position 14
export const toolbarItems:readonly (ActionName|'separator'|'expand')[]=[
	'new-tab','new-window','separator','copy','paste','separator','search','separator',
	'prev-tab','next-tab','separator','preferences','separator','contents','expand','fullscreen',
];
// the menubar: terminal_window_create_menu calls in terminal_window_init
export const menubarMenus:readonly ActionName[]=['file-menu','edit-menu','view-menu','terminal-menu','tabs-menu','help-menu'];

export interface RestartState {
	gridSize:{columns:number;rows:number}|null;display:string|null;role:string|null;workspace:number;
	fullscreen:boolean;menubar:boolean;decorated:boolean;toolbar:boolean;zoom:number;font:string|null;
	// terminal_screen_get_restart_command of each tab, in notebook order
	tabs:readonly {command:readonly string[];active:boolean}[];
}
// terminal_window_get_restart_command, after the final g_slist_reverse
export function restartCommand(s:RestartState):string[]{
	let result:string[]=[];
	const prepend=(...v:string[])=>{for(const x of v)result.unshift(x);};
	if(s.gridSize)prepend('--geometry='+s.gridSize.columns+'x'+s.gridSize.rows);
	if(s.display!=null)prepend('--display',s.display);
	if(s.role!=null)prepend('--role='+s.role);
	if(s.workspace!==-1)prepend('--workspace',String(s.workspace));
	if(s.fullscreen)prepend('--fullscreen');
	prepend(s.menubar?'--show-menubar':'--hide-menubar');
	prepend(s.decorated?'--show-borders':'--hide-borders');
	prepend(s.toolbar?'--show-toolbar':'--hide-toolbar');
	if(s.zoom!==ZOOM_LEVEL_DEFAULT)prepend('--zoom='+s.zoom);
	if(s.font!=null)prepend('--font='+s.font);
	s.tabs.forEach((tab,i)=>{
		if(i!==0)prepend('--tab');
		if(tab.active)prepend('--active-tab');
		// g_slist_concat (screen restart command, result): the screen list
		// is already in reverse order, like the one built here
		result=[...tab.command,...result];
	});
	return result.reverse();
}
