// Thunar 4.21.7 c5787ce8, thunar/thunar-navigator.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// GType registration/base_init/class_init replaced by TS interface and GObject signals.
import { GObject } from '../../vgtk/object';

export interface NavigatorFile {
	readonly uri: string;
	readonly displayName: string;
	readonly directory: boolean;
	readonly mounted: boolean;
}

export interface ThunarNavigator extends GObject {
	getCurrentDirectory(): NavigatorFile | null;
	setCurrentDirectory(directory: NavigatorFile | null, grabFocus: boolean): Promise<void>;
}

export function getCurrentDirectory(navigator: ThunarNavigator): NavigatorFile | null {
	return navigator.getCurrentDirectory();
}

export function setCurrentDirectory(navigator: ThunarNavigator, directory: NavigatorFile | null, grabFocus: boolean): Promise<void> {
	return navigator.setCurrentDirectory(directory, grabFocus);
}

export function changeDirectory(navigator: ThunarNavigator, directory: NavigatorFile, grabFocus: boolean): void {
	if (!directory.directory) return;
	navigator.emit('change-directory', directory, grabFocus);
}

export function openNewTab(navigator: ThunarNavigator, directory: NavigatorFile): void {
	if (!directory.directory) return;
	navigator.emit('open-new-tab', directory);
}
