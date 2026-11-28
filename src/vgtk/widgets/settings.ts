import { GObject } from '../object';

export class GtkSettings extends GObject {
	private static instance?:GtkSettings;
	static getDefault():GtkSettings{return this.instance??=new GtkSettings();}
	constructor(properties: Record<string,unknown> = {}) { super({'gtk-theme-name':'Arc','gtk-icon-theme-name':'Adwaita','gtk-font-name':'Sans 10','gtk-alternative-button-order':false,'gtk-button-images':false,'gtk-primary-button-warps-slider':true,'gtk-long-press-time':500,'gtk-dnd-drag-threshold':8,
		// gtksettings.c defaults. GTK 3.10+ ignores gtk-auto-mnemonics (labels
		// hard-code it TRUE); gtk-enable-mnemonics still gates display and keys.
		'gtk-enable-mnemonics':true,'gtk-auto-mnemonics':true,...properties}); }
}
