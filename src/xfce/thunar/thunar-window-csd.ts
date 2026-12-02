// Thunar 4.21.7 c5787ce8, thunar/thunar-window.c: the client-side
// decoration that misc-use-csd selects when a window is created
// (thunar_window_init) and thunar_window_csd_update. GPL-2.0-or-later;
// see THUNAR.LICENSE.

// thunar-window.c:72
export const DEFAULT_LOCATION_BAR_MARGIN=5;
// thunar_window_csd_update: margin that leaves a drag area around the
// location bar while the location toolbar is the header bar's title
export const CSD_LOCATION_BAR_MARGIN=15;

export type ThunarCsdWidget='menubar'|'location-toolbar';
export interface ThunarCsdPlacement {
	/** gtk_header_bar_set_custom_title */
	inHeaderBar:ThunarCsdWidget;
	/** gtk_grid_attach (window->grid, ..., 0, 0, 1, 1) */
	belowHeaderBar:ThunarCsdWidget;
	/** gtk_widget_set_margin_start/end on window->location_bar */
	locationBarMargin:number;
}
// thunar_window_csd_update: the visible menubar takes the header bar,
// otherwise the location toolbar does and the hidden menubar stays in
// the grid
export function thunarWindowCsdPlacement(menubarVisible:boolean):ThunarCsdPlacement{
	return menubarVisible
		?{inHeaderBar:'menubar',belowHeaderBar:'location-toolbar',locationBarMargin:DEFAULT_LOCATION_BAR_MARGIN}
		:{inHeaderBar:'location-toolbar',belowHeaderBar:'menubar',locationBarMargin:CSD_LOCATION_BAR_MARGIN};
}
// the GtkHeaderBar window button icons, gtk_image_new_from_icon_name at
// GTK_ICON_SIZE_MENU with use-fallback (gtkheaderbar.c)
export const csdWindowIcons:Readonly<Record<string,string>>={
	'window-minimize':'window-minimize-symbolic','window-maximize':'window-maximize-symbolic',
	'window-restore':'window-restore-symbolic','window-close':'window-close-symbolic',
};
