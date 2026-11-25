// libxfce4ui 4.21.9, libxfce4kbd-private/xfce-shortcuts-editor.c.
// SPDX-License-Identifier: GPL-2.0-or-later.
// Worker translation of conflict checks, edit, clear and reset. This dialog
// supplies no overlap groups, matching xfdesktop-keyboard-shortcuts-settings.c.
import { canonicalAccelerator, type DesktopAccelerators } from './xfdesktop-keyboard-shortcuts';
export function xfce_shortcuts_editor_shortcut_check(model:DesktopAccelerators,path:string,shortcut:string):string|undefined{
	const key=canonicalAccelerator(shortcut);if(!key)return;
	for(const [other,accel] of model.values)if(other!==path&&accel===key)return other;
}
export async function xfce_shortcuts_editor_validate_shortcut(model:DesktopAccelerators,path:string,shortcut:string):Promise<string|undefined>{
	if(!model.defaults.has(path))throw Error('Unknown accelerator path');
	const value=canonicalAccelerator(shortcut);
	if(!value)throw Error('Invalid shortcut');
	const conflict=xfce_shortcuts_editor_shortcut_check(model,path,value);
	if(conflict)return conflict.split('/').at(-1);
	model.values.set(path,value);await model.xfdesktop_keyboard_shortcuts_save();
}
export async function xfce_shortcuts_editor_shortcut_clear_clicked(model:DesktopAccelerators,path:string):Promise<void>{
	if(!model.defaults.has(path))throw Error('Unknown accelerator path');
	model.values.set(path,'');await model.xfdesktop_keyboard_shortcuts_save();
}
export async function xfce_shortcuts_editor_shortcut_reset_clicked(model:DesktopAccelerators,path:string):Promise<string|undefined>{
	const value=model.defaults.get(path);if(value===undefined)throw Error('Unknown accelerator path');
	if(!value){await xfce_shortcuts_editor_shortcut_clear_clicked(model,path);return;}
	return xfce_shortcuts_editor_validate_shortcut(model,path,value);
}
