// Thunar 4.21.7 c5787ce8, thunar-component.c (38-126).
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Selected-file lists cross the worker/view boundary as canonical guest
// URIs; the active ThunarStandardView remains their authority.
import type { ThunarNavigator } from './thunar-navigator';

export interface ThunarComponent extends ThunarNavigator {
	getSelectedFiles?():readonly string[];
	setSelectedFiles?(files:readonly string[]):void;
}
export function getSelectedFiles(component:ThunarComponent):readonly string[]|null{
	return component.getSelectedFiles?.()??null;
}
export function setSelectedFiles(component:ThunarComponent,files:readonly string[]):void{
	component.setSelectedFiles?.(files);
}
