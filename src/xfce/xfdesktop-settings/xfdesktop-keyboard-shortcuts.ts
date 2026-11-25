// xfdesktop 4.21.1, common/xfdesktop-keyboard-shortcuts.c, 37729c47.
// Copyright (c) 2024 Brian Tarricone. SPDX-License-Identifier: GPL-2.0-or-later.
export interface ShortcutEntry { id: string; path: string; defaultAccelerator: string; label: string | null }
export interface ShortcutSection { name: string; entries: ShortcutEntry[] }
export const sections: ShortcutSection[] = [
	{name: "Desktop", entries: [
		{"id": "XFCE_DESKTOP_ACTION_RELOAD", "path": "<Actions>/XfceDesktop/reload", "defaultAccelerator": "<Primary>r", "label": "_Reload"},
		{"id": "XFCE_DESKTOP_ACTION_RELOAD_ALT_1", "path": "<Actions>/XfceDesktop/reload-1", "defaultAccelerator": "F5", "label": null},
		{"id": "XFCE_DESKTOP_ACTION_RELOAD_ALT_2", "path": "<Actions>/XfceDesktop/reload-2", "defaultAccelerator": "Reload", "label": null},
		{"id": "XFCE_DESKTOP_ACTION_POPUP_PRIMARY_MENU", "path": "<Actions>/XfceDesktop/primary-menu", "defaultAccelerator": "<Shift>F10", "label": "Activate _Primary Menu"},
		{"id": "XFCE_DESKTOP_ACTION_POPUP_PRIMARY_MENU_ALT_1", "path": "<Actions>/XfceDesktop/primary-menu-2", "defaultAccelerator": "Menu", "label": null},
		{"id": "XFCE_DESKTOP_ACTION_POPUP_SECONDARY_MENU", "path": "<Actions>/XfceDesktop/secondary-menu", "defaultAccelerator": "<Primary><Shift>F10", "label": "Activate _Secondary Menu"},
		{"id": "XFCE_DESKTOP_ACTION_POPUP_SECONDARY_MENU_ALT_1", "path": "<Actions>/XfceDesktop/secondary-menu-2", "defaultAccelerator": "<Primary>Menu", "label": null},
		{"id": "XFCE_DESKTOP_ACTION_NEXT_BACKGROUND", "path": "<Actions>/XfceDesktop/next-background", "defaultAccelerator": "", "label": "Cycle Next Background"},
	]},
	{name: "Icons", entries: [
		{"id": "XFDESKTOP_ICON_VIEW_ACTION_ACTIVATE", "path": "<Actions>/XfdesktopIconView/activate", "defaultAccelerator": "space", "label": "_Activate Icon"},
		{"id": "XFDESKTOP_ICON_VIEW_ACTION_ACTIVATE_ALT_1", "path": "<Actions>/XfdesktopIconView/activate-2", "defaultAccelerator": "KP_Space", "label": null},
		{"id": "XFDESKTOP_ICON_VIEW_ACTION_ACTIVATE_ALT_2", "path": "<Actions>/XfdesktopIconView/activate-3", "defaultAccelerator": "Return", "label": null},
		{"id": "XFDESKTOP_ICON_VIEW_ACTION_ACTIVATE_ALT_3", "path": "<Actions>/XfdesktopIconView/activate-4", "defaultAccelerator": "ISO_Enter", "label": null},
		{"id": "XFDESKTOP_ICON_VIEW_ACTION_ACTIVATE_ALT_4", "path": "<Actions>/XfdesktopIconView/activate-5", "defaultAccelerator": "KP_Enter", "label": null},
		{"id": "XFDESKTOP_ICON_VIEW_ACTION_TOGGLE_CURSOR", "path": "<Actions>/XfdesktopIconView/toggle-cursor", "defaultAccelerator": "<Primary>space", "label": "_Toggle Cursor Icon"},
		{"id": "XFDESKTOP_ICON_VIEW_ACTION_TOGGLE_CURSOR_ALT_1", "path": "<Actions>/XfdesktopIconView/toggle-cursor-2", "defaultAccelerator": "<Primary>KP_Space", "label": null},
		{"id": "XFDESKTOP_ICON_VIEW_ACTION_SELECT_ALL", "path": "<Actions>/XfdesktopIconView/select-all", "defaultAccelerator": "<Primary>a", "label": "Select _All"},
		{"id": "XFDESKTOP_ICON_VIEW_ACTION_UNSELECT_ALL", "path": "<Actions>/XfdesktopIconView/unselect-all", "defaultAccelerator": "Escape", "label": "U_nselect All"},
		{"id": "XFDESKTOP_ICON_VIEW_ACTION_ARRANGE_ICONS", "path": "<Actions>/XfdesktopIconView/arrange-icons", "defaultAccelerator": "", "label": "A_rrange Icons"},
	]},
	{name: "Window Icons", entries: [
		{"id": "XFDESKTOP_WINDOW_ICON_MANAGER_ACTION_UNMINIMIZE", "path": "<Actions>/XfdesktopWindowIconManager/unminimize", "defaultAccelerator": "<Primary>O", "label": "Un_minimize Window"},
		{"id": "XFDESKTOP_WINDOW_ICON_MANAGER_ACTION_CLOSE", "path": "<Actions>/XfdesktopWindowIconManager/close", "defaultAccelerator": "<Primary>C", "label": "_Close Window"},
	]},
	{name: "File Icons", entries: [
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_CREATE_FOLDER", "path": "<Actions>/XfdesktopFileIconManager/create-folder", "defaultAccelerator": "<Primary><Shift>n", "label": "Create _Folder"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_CREATE_DOCUMENT", "path": "<Actions>/XfdesktopFileIconManager/create-document", "defaultAccelerator": "", "label": "Create _Document"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_OPEN", "path": "<Actions>/XfdesktopFileIconManager/open", "defaultAccelerator": "<Primary>o", "label": "_Open"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_OPEN_WITH_OTHER", "path": "<Actions>/XfdesktopFileIconManager/open-with-other", "defaultAccelerator": "", "label": "Ope_n With Other Application"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_OPEN_FILESYSTEM", "path": "<Actions>/XfdesktopFileIconManager/open-filesystem", "defaultAccelerator": "", "label": "Open _Filesystem"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_OPEN_HOME", "path": "<Actions>/XfdesktopFileIconManager/open-home", "defaultAccelerator": "<Alt>Home", "label": "Open _Home"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_OPEN_TRASH", "path": "<Actions>/XfdesktopFileIconManager/open-trash", "defaultAccelerator": "", "label": "Open _Trash"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_RENAME", "path": "<Actions>/XfdesktopFileIconManager/rename", "defaultAccelerator": "F2", "label": "_Rename"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_CUT", "path": "<Actions>/XfdesktopFileIconManager/cut", "defaultAccelerator": "<Primary>x", "label": "Cu_t"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_CUT_ALT_1", "path": "<Actions>/XfdesktopFileIconManager/cut-2", "defaultAccelerator": "", "label": null},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_COPY", "path": "<Actions>/XfdesktopFileIconManager/copy", "defaultAccelerator": "<Primary>c", "label": "_Copy"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_COPY_ALT_1", "path": "<Actions>/XfdesktopFileIconManager/copy-2", "defaultAccelerator": "<Primary>Insert", "label": null},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_PASTE", "path": "<Actions>/XfdesktopFileIconManager/paste", "defaultAccelerator": "<Primary>v", "label": "_Paste"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_PASTE_ALT_1", "path": "<Actions>/XfdesktopFileIconManager/paste-2", "defaultAccelerator": "<Shift>Insert", "label": null},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_PASTE_INTO_FOLDER", "path": "<Actions>/XfdesktopFileIconManager/paste-into-folder", "defaultAccelerator": "", "label": "Paste _Into Folder"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_TRASH", "path": "<Actions>/XfdesktopFileIconManager/trash", "defaultAccelerator": "Delete", "label": "Mo_ve to Trash"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_TRASH_ALT_1", "path": "<Actions>/XfdesktopFileIconManager/trash-2", "defaultAccelerator": "KP_Delete", "label": null},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_TRASH_ALT_2", "path": "<Actions>/XfdesktopFileIconManager/trash-3", "defaultAccelerator": "", "label": null},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_EMPTY_TRASH", "path": "<Actions>/XfdesktopFileIconManager/empty-trash", "defaultAccelerator": "", "label": "_Empty Trash"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_DELETE", "path": "<Actions>/XfdesktopFileIconManager/delete", "defaultAccelerator": "<Shift>Delete", "label": "_Delete"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_DELETE_ALT_1", "path": "<Actions>/XfdesktopFileIconManager/delete-2", "defaultAccelerator": "<Shift>KP_Delete", "label": null},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_DELETE_ALT_2", "path": "<Actions>/XfdesktopFileIconManager/delete-3", "defaultAccelerator": "", "label": null},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_TOGGLE_SHOW_HIDDEN", "path": "<Actions>/XfdesktopFileIconManager/toggle-show-hidden", "defaultAccelerator": "<Primary>h", "label": "Show _Hidden Files"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_PROPERTIES", "path": "<Actions>/XfdesktopFileIconManager/properties", "defaultAccelerator": "<Alt>Return", "label": "_Properties"},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_PROPERTIES_ALT_1", "path": "<Actions>/XfdesktopFileIconManager/properties-2", "defaultAccelerator": "<Alt>ISO_Enter", "label": null},
		{"id": "XFDESKTOP_FILE_ICON_MANAGER_ACTION_PROPERTIES_ALT_2", "path": "<Actions>/XfdesktopFileIconManager/properties-3", "defaultAccelerator": "<Alt>KP_Enter", "label": null},
	]},
];

import type { FileSystem, Unsubscribe } from '../../vgtk/platform';
const ACCEL_MAP_REL_FILE='xfce4/desktop/accels.scm';
export function canonicalAccelerator(value:string):string{
	const mods=new Set([...value.matchAll(/<([^>]+)>/g)].map(m=>m[1].toLowerCase()));
	const key=value.replace(/<[^>]+>/g,'');
	if(!key)return '';
	const result=(mods.has('shift')?'<Shift>':'')+(['primary','control','ctrl'].some(m=>mods.has(m))?'<Primary>':'')+
		(mods.has('alt')||mods.has('mod1')?'<Alt>':'')+(mods.has('super')?'<Super>':'')+(mods.has('meta')?'<Meta>':'');
	return result+(/^[A-Z]$/.test(key)?key.toLowerCase():key);
}
export function parseAccelMap(text:string):Map<string,string>{
	const map=new Map<string,string>();
	for(const line of text.split('\n')){
		const match=/^\s*\(gtk_accel_path\s+("(?:\\.|[^"\\])*")\s+("(?:\\.|[^"\\])*")\s*\)/.exec(line);
		if(match)try{map.set(JSON.parse(match[1]),canonicalAccelerator(JSON.parse(match[2])));}catch{/* malformed line */}
	}
	return map;
}
export function accelMapText(values:ReadonlyMap<string,string>,defaults:ReadonlyMap<string,string>):string{
	const lines=['; xfdesktop-settings GtkAccelMap rc-file         -*- scheme -*-','; this file is an automated accelerator map dump',';'];
	for(const [path,value] of values)lines.push((defaults.get(path)===value?'; ':'')+'(gtk_accel_path '+JSON.stringify(path)+' '+JSON.stringify(value)+')');
	return lines.join('\n')+'\n';
}
export class DesktopAccelerators{
	readonly defaults=new Map(sections.flatMap(section=>section.entries.map(entry=>[entry.path,canonicalAccelerator(entry.defaultAccelerator)] as const)));
	readonly values=new Map(this.defaults);
	private unsubscribe?:Unsubscribe;
	private readonly filename:string;
	private readonly lookupPaths:string[];
	private writing=Promise.resolve();
	private dead=false;
	constructor(private readonly fs:FileSystem,env:Readonly<Record<string,string>>,private readonly changed:()=>void){
		const root=env.XDG_CONFIG_HOME||((env.HOME||'/home/user')+'/.config');
		this.filename=root+'/'+ACCEL_MAP_REL_FILE;
		this.lookupPaths=[this.filename,...(env.XDG_CONFIG_DIRS||'/etc/xdg').split(':').filter(Boolean).map(d=>d+'/'+ACCEL_MAP_REL_FILE)];
	}
	async find_accel_map_filename():Promise<string|undefined>{
		for(const p of this.lookupPaths)try{if(!(await this.fs.stat(p)).directory)return p;}catch{}
		return undefined;
	}
	async load_accel_map():Promise<boolean>{
		const filename=await this.find_accel_map_filename();if(!filename)return false;
		const values=parseAccelMap(new TextDecoder().decode(await this.fs.readFile(filename)));
		if(this.dead)return false;
		this.values.clear();for(const [path,value] of this.defaults)this.values.set(path,value);
		for(const [path,value] of values)this.values.set(path,value);
		this.changed();return true;
	}
	watch_accel_map_directory():void{this.watch_accel_map_file();}
	unwatch_accel_map_file():void{this.unsubscribe?.();this.unsubscribe=undefined;}
	watch_accel_map_file():void{
		this.unwatch_accel_map_file();
		this.unsubscribe=this.fs.watch(this.filename,()=>{if(!this.dead)void this.writing.then(()=>this.load_accel_map()).catch(()=>{});});
	}
	async xfdesktop_keyboard_shortcuts_init():Promise<void>{
		await this.load_accel_map();this.watch_accel_map_file();
	}
	async xfdesktop_keyboard_shortcuts_save():Promise<void>{
		const content=accelMapText(this.values,this.defaults);
		const save=this.writing.then(async()=>{
			await this.fs.mkdir(this.filename.slice(0,this.filename.lastIndexOf('/')),true);
			await this.fs.writeFileAtomic(this.filename,new TextEncoder().encode(content));
		});
		this.writing=save.catch(()=>{});await save;
	}
	async xfdesktop_keyboard_shortcuts_shutdown():Promise<void>{this.dead=true;this.unwatch_accel_map_file();await this.writing;}
}
