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
.thunar .g-toolbar .g-entry { flex: 1 1 auto !important; width: 100% !important; min-width: 0 !important; height: 26px !important; min-height: 26px !important; align-self: center !important; box-sizing: border-box !important; }
.thunar .sidebar, .thunar .sidebar .g-treeview { user-select: none !important; -webkit-user-select: none !important; }
.thunar .sidebar .g-treeview img[src*="crispEdges"] { image-rendering: pixelated !important; image-rendering: crisp-edges !important; }
.thunar .sidebar .g-treeview:active, .thunar .sidebar .g-treeview.view:active, .thunar .sidebar .g-treeview:focus, .thunar .sidebar .g-treeview.view:focus { background-color: inherit !important; }
.thunar .sidebar .g-treeview tbody tr:not(.selected):active { background-color: transparent !important; }
.thunar #example { border-radius: 10px !important; }
.thunar .thunar-search-bar { padding: 4px 6px; border-bottom: 1px solid var(--vgtk-color-borders, rgba(0, 0, 0, 0.15)); }
.thunar .thunar-search-bar .thunar-search-count { opacity: 0.75; font-size: 0.9em; padding: 0 4px; }
`;

export function installThunarApplicationCss(document:Document):()=>void{
	const style=document.createElement('style');
	style.dataset.thunarApplicationCss='';
	style.textContent=thunarApplicationCss;
	document.head.append(style);
	return ()=>style.remove();
}
