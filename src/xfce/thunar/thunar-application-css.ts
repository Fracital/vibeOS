// Thunar 4.21.7 c5787ce8, thunar_application_load_css (thunar-application.c:761-779).
// GTK_STYLE_PROVIDER_PRIORITY_APPLICATION outranks the guest theme. Scope the
// literal declarations to Thunar and use important to preserve that priority
// across the browser CSS cascade. GTK node names, symbolic colors and
// :drop(active) use the existing vgtk CSS representation.
export const thunarApplicationCss = `
.thunar .location-button { margin-right: 0 !important; }
.thunar .sidebar { border-top-style: solid !important; }
.thunar .preview-pane { border-left-width: 0px !important; border-right-width: 0px !important; border-bottom-width: 0px !important; }
.thunar .standard-view { border-left-width: 0px !important; border-right-width: 0px !important; }
.thunar .standard-view.drop-active { border-width: 2px !important; }
.thunar .split-view-inactive-pane .view { background-color: var(--vgtk-color-theme_unfocused_bg_color) !important; }
.thunar .g-headerbar .g-toolbar { background: none !important; }
.thunar .g-toolbar:not([hidden]) { display: flex !important; align-items: center !important; padding: 2px 4px !important; min-height: 30px !important; }
.thunar .g-toolbar .g-toolbutton:not([hidden]), .thunar .g-toolbar .g-toolitem:not([hidden]) { display: inline-flex !important; align-items: center !important; align-self: center !important; margin: 0 !important; }
.thunar .g-toolbar .g-toolbutton > button:not([hidden]) { display: inline-flex !important; align-items: center !important; justify-content: center !important; min-width: 26px !important; height: 26px !important; min-height: 26px !important; padding: 0 5px !important; margin: 0 !important; box-sizing: border-box !important; }
.thunar .g-toolbar .g-toolbutton > button img:not([hidden]) { display: block !important; width: 16px !important; height: 16px !important; max-width: 16px !important; max-height: 16px !important; }
.thunar .g-toolbar .g-entry { flex: 1 1 auto !important; width: 100% !important; min-width: 0 !important; height: 26px !important; min-height: 26px !important; padding: 2px 6px !important; line-height: 20px !important; align-self: center !important; box-sizing: border-box !important; }
.thunar .g-menubar:not([hidden]) { display: flex !important; align-items: center !important; min-height: 24px !important; padding: 0 2px !important; box-sizing: border-box !important; }
.thunar .g-menubar > .g-menuitem { padding: 2px 6px !important; min-height: 22px !important; line-height: 18px !important; box-sizing: border-box !important; }
.thunar .g-statusbar:not([hidden]) { display: flex !important; align-items: center !important; min-height: 22px !important; padding: 2px 8px !important; font-size: 12px !important; line-height: 18px !important; box-sizing: border-box !important; border-top: 1px solid var(--vgtk-color-borders, rgba(0, 0, 0, 0.12)) !important; }
.thunar .standard-view .g-treeview thead th.g-button { min-height: 24px !important; height: 24px !important; padding: 2px 6px !important; font-size: 12px !important; line-height: 18px !important; box-sizing: border-box !important; }
.thunar .standard-view .g-treeview tbody tr.g-row { height: var(--thunar-details-row-height, 24px) !important; min-height: 22px !important; line-height: 18px !important; box-sizing: border-box !important; }
.thunar .standard-view .g-treeview tbody td { padding: 2px 6px !important; vertical-align: middle !important; white-space: nowrap !important; overflow: hidden !important; text-overflow: ellipsis !important; box-sizing: border-box !important; }
.thunar .standard-view .g-treeview tbody tr.drop-target, .thunar .standard-view .g-iconview .g-cell.drop-target { outline: 2px solid var(--vgtk-color-theme_selected_bg_color, #3584e4) !important; outline-offset: -2px !important; background-color: color-mix(in srgb, var(--vgtk-color-theme_selected_bg_color, #3584e4) 16%, transparent) !important; }
.thunar .thunar-emblem-icon { display: inline-block !important; width: 12px !important; height: 12px !important; object-fit: contain !important; vertical-align: middle !important; pointer-events: none !important; }
.thunar .sidebar, .thunar .sidebar .g-treeview { user-select: none !important; -webkit-user-select: none !important; }
.thunar .sidebar .g-treeview img[src*="crispEdges"], .thunar .sidebar .g-treeview img[src*="/icons/vm-os/"] { image-rendering: pixelated !important; image-rendering: crisp-edges !important; }
.thunar .sidebar .g-treeview:active, .thunar .sidebar .g-treeview.view:active, .thunar .sidebar .g-treeview:focus, .thunar .sidebar .g-treeview.view:focus { background-color: inherit !important; }
.thunar .sidebar .g-treeview tbody tr:not(.selected):active { background-color: transparent !important; }
.thunar #example { border-radius: 10px !important; }
.thunar .thunar-search-bar { padding: 4px 6px; border-bottom: 1px solid var(--vgtk-color-borders, rgba(0, 0, 0, 0.15)); }
.thunar .thunar-search-bar .thunar-search-count { opacity: 0.75; font-size: 0.9em; padding: 0 4px; }
.thunar .thunar-typeahead-popup { position: absolute; right: 6px; bottom: 6px; z-index: 20; display: inline-flex; align-items: center; gap: 4px; padding: 3px 6px; min-width: 160px; max-width: 240px; background: var(--vgtk-color-theme_base_color, #ffffff); color: var(--vgtk-color-theme_text_color, #2e3436); border: 1px solid var(--vgtk-color-borders, rgba(0, 0, 0, 0.28)); border-radius: 3px; box-shadow: 0 2px 6px rgba(0, 0, 0, 0.22); box-sizing: border-box; }
.thunar .thunar-typeahead-popup[hidden] { display: none !important; }
.thunar .thunar-typeahead-popup:focus-within { border-color: var(--vgtk-color-theme_selected_bg_color, #3584e4); }
.thunar .thunar-typeahead-popup.error, .thunar .thunar-typeahead-popup.error:focus-within { border-color: var(--vgtk-color-error_color, #cc0000); background: color-mix(in srgb, var(--vgtk-color-error_color, #cc0000) 8%, var(--vgtk-color-theme_base_color, #ffffff)); }
.thunar .thunar-typeahead-popup .thunar-typeahead-icon { display: inline-flex; align-items: center; justify-content: center; width: 14px; height: 14px; flex: 0 0 14px; opacity: 0.7; color: var(--vgtk-color-theme_text_color, #2e3436); pointer-events: none; }
.thunar .thunar-typeahead-popup.error .thunar-typeahead-icon { color: var(--vgtk-color-error_color, #cc0000); opacity: 0.9; }
.thunar .thunar-typeahead-popup .thunar-typeahead-entry { flex: 1 1 auto; min-width: 0; width: 100%; border: 0; outline: none; background: transparent; color: inherit; font: inherit; font-size: 12px; line-height: 18px; padding: 0; margin: 0; }
`;

export function installThunarApplicationCss(document:Document):()=>void{
	const style=document.createElement('style');
	style.dataset.thunarApplicationCss='';
	style.textContent=thunarApplicationCss;
	document.head.append(style);
	return ()=>style.remove();
}
