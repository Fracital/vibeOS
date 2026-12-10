// Windows XP Luna (NT 5.1 shell/themes/luna) and Windows 9x Classic (Redmond)
// GTK3 stylesheet polish appended after the guest theme CSS in LiveTheme.
// Fixes B00merang RedmondXP border defects (such as 3px #000000 sidebar bars and
// black entry borders) and applies authentic NT 5.1 colors, menus, tabs, and crisp fonts.

export function redmondThemeCss(theme: string, scope: string): string {
	const s = '.' + scope;
	if (theme === 'RedmondXP') {
		return `
/* Windows XP Luna (NT 5.1) system tokens and crisp non-antialiased typography */
${s} {
	--vgtk-color-theme_bg_color: #ece9d8;
	--vgtk-color-theme_fg_color: #000000;
	--vgtk-color-theme_base_color: #ffffff;
	--vgtk-color-theme_text_color: #000000;
	--vgtk-color-theme_selected_bg_color: #316ac5;
	--vgtk-color-theme_selected_fg_color: #ffffff;
	--vgtk-color-borders: #aca899;
	--vgtk-color-insensitive_fg_color: #aca899;
	--vgtk-color-menu_bg: #ffffff;
	--vgtk-color-tooltip_bg_color: #ffffe1;
	--vgtk-color-tooltip_fg_color: #000000;
	--vgtk-color-btn_light: #f1efe2;
	--vgtk-color-btn_dk_shadow: #716f64;
	--vgtk-font-family: Tahoma, "MS Sans Serif", "Open Sans", sans-serif;
	--vgtk-font-size: 11px;
	font-family: Tahoma, "MS Sans Serif", "Open Sans", sans-serif;
	font-size: 11px;
	line-height: 14px;
	-webkit-font-smoothing: none;
	-moz-osx-font-smoothing: unset;
	font-smooth: never;
	text-rendering: optimizeSpeed;
}
${s} * {
	-webkit-font-smoothing: none;
	-moz-osx-font-smoothing: unset;
	font-smooth: never;
	text-rendering: optimizeSpeed;
}

/* Fix thick black bar on Thunar sidebar / scrolledwindow frames and entries */
${s} .sidebar,
${s} .g-scrolledwindow.sidebar,
${s} .g-paned .sidebar {
	border-width: 1px;
	border-color: #7f9db9;
	border-top-width: 1px;
	border-top-color: #aca899;
}
${s} .g-scrolledwindow.frame,
${s} .g-scrolledwindow > .g-viewport.frame {
	border: 1px solid #7f9db9;
}
${s} .g-entry,
${s} .g-spinbutton.horizontal {
	border: 1px solid #7f9db9;
	border-radius: 0;
	background-color: #ffffff;
	color: #000000;
	box-shadow: none;
}
${s} .g-entry:focus,
${s} .g-entry:focus-within,
${s} .g-spinbutton.horizontal:focus-within {
	border-color: #316ac5;
}
${s} .g-entry:disabled,
${s} .g-spinbutton.horizontal:disabled {
	background-color: #ece9d8;
	border-color: #aca899;
	color: #716f64;
}
${s} .g-toolbar,
${s} .primary-toolbar {
	background-color: #ece9d8;
	color: #000000;
	border-top: none;
	border-left: none;
	border-right: none;
	border-bottom: 1px solid #aca899;
	box-shadow: inset 0 1px 0 #ffffff;
}
${s} .g-paned > .g-separator {
	background-color: #ece9d8;
	border-left: 1px solid #aca899;
	border-right: 1px solid #ffffff;
}

/* Windows XP Luna push buttons: #ffffff -> #ecebe5 gradient, #003c74 border, orange hover glow */
${s} .g-button:not(.flat):not(.link):not(.radio):not(.check):not(.panel-applicationsmenu-button):not(.tasklist-button):not(.group):not(.panel-clock-button):not(.panel-actions-button) {
	background: linear-gradient(to bottom, #ffffff 0%, #f4f3ee 48%, #ecebe5 100%);
	color: #000000;
	border: 1px solid #003c74;
	border-radius: 3px;
	box-shadow: inset 0 -1px 1px rgba(0, 0, 0, 0.08), inset 1px 1px 0 #ffffff;
}
${s} .g-button:not(.flat):not(.link):not(.radio):not(.check):not(.panel-applicationsmenu-button):not(.tasklist-button):not(.group):not(.panel-clock-button):not(.panel-actions-button):hover:not(:disabled):not([aria-disabled="true"]) {
	background: linear-gradient(to bottom, #ffffff 0%, #f7f6f1 48%, #efeee8 100%);
	border-color: #003c74;
	box-shadow: inset 0 0 0 1px #e68b2c, inset 0 0 0 2px #fdd889;
}
${s} .g-button:not(.flat):not(.link):not(.radio):not(.check):not(.panel-applicationsmenu-button):not(.tasklist-button):not(.group):not(.panel-clock-button):not(.panel-actions-button):is(.default, :focus-visible):not(:disabled):not([aria-disabled="true"]) {
	border-color: #003c74;
	box-shadow: inset 0 0 0 1px #6982ee, inset 0 0 0 2px #b6cef7;
}
${s} .g-button:not(.flat):not(.link):not(.radio):not(.check):not(.panel-applicationsmenu-button):not(.tasklist-button):not(.group):not(.panel-clock-button):not(.panel-actions-button):is(:active, .checked):not(:disabled):not([aria-disabled="true"]) {
	background: linear-gradient(to bottom, #e2e1d9 0%, #eae9e1 55%, #f3f2ec 100%);
	border-color: #003c74;
	box-shadow: inset 1px 1px 2px rgba(0, 0, 0, 0.16);
}
${s} .g-button:not(.flat):not(.link):not(.radio):not(.check):not(.panel-applicationsmenu-button):not(.tasklist-button):not(.group):not(.panel-clock-button):not(.panel-actions-button):is(:disabled, [aria-disabled="true"]) {
	background: #f5f4ea;
	border-color: #c9c7ba;
	color: #a1a192;
	box-shadow: none;
}

/* Windows XP Luna menubar and popup menus */
${s} .g-menubar {
	background-color: #ece9d8;
	color: #000000;
	border-bottom: 1px solid #aca899;
	min-height: 22px;
}
${s} .g-menubar > .g-menuitem:not([hidden]) {
	padding: 2px 7px;
	color: #000000;
	background: transparent;
}
${s} .g-menubar > .g-menuitem:not([hidden]):not([aria-disabled="true"]):is(:hover, [data-vgtk-menu-selected]) {
	background-color: #316ac5;
	color: #ffffff;
}
${s}.vgtk-menu-surface > .g-decoration {
	border-radius: 0;
	box-shadow: 2px 2px 3px rgba(0, 0, 0, 0.28), 0 0 0 1px #aca899;
}
${s}.vgtk-menu-surface > .g-menu,
${s} .g-menu {
	background-color: #ffffff;
	color: #000000;
	border: 1px solid #aca899;
	border-radius: 0;
	padding: 2px;
	box-shadow: 2px 2px 3px rgba(0, 0, 0, 0.28);
}
${s} .g-menu > .g-menuitem:not([hidden]) {
	min-height: 20px;
	padding: 2px 14px 2px 6px;
	color: #000000;
	border-radius: 0;
}
${s} .g-menu > .g-menuitem:not([hidden]):not([aria-disabled="true"]):is(:hover, [data-vgtk-menu-selected], :focus-visible) {
	background-color: #316ac5;
	color: #ffffff;
}
${s} .g-menu > .g-menuitem:is(:disabled, [aria-disabled="true"]) {
	color: #aca899;
}
${s} .g-menu > .g-separator,
${s} .g-menu > [role="separator"] {
	height: 1px;
	min-height: 1px;
	margin: 3px 2px;
	background-color: #aca899;
}

/* Windows XP Luna GtkNotebook tabs with 3px orange active top highlight */
${s} .g-notebook > .g-header {
	background-color: #ece9d8;
	border: none;
	box-shadow: none;
}
${s} .g-notebook > .g-header > .g-tabs {
	background-color: transparent;
	gap: 1px;
	padding: 2px 2px 0;
}
${s} .g-notebook > .g-header > .g-tabs > .g-tab {
	background: linear-gradient(to bottom, #ffffff 0%, #f4f3ee 45%, #e6e4dc 100%);
	color: #000000;
	border: 1px solid #91a7b4;
	border-bottom-color: #919b9c;
	border-radius: 3px 3px 0 0;
	padding: 3px 9px;
	margin-top: 2px;
	box-shadow: none;
}
${s} .g-notebook > .g-header > .g-tabs > .g-tab:hover:not(.checked):not([aria-selected="true"]) {
	background: linear-gradient(to bottom, #ffffff 0%, #f8f7f2 50%, #eceae2 100%);
	border-color: #919b9c;
	box-shadow: inset 0 2px 0 #e68b2c;
}
${s} .g-notebook > .g-header > .g-tabs > .g-tab:is(.checked, [aria-selected="true"]) {
	background: #fcfcfe;
	color: #000000;
	border: 1px solid #919b9c;
	border-bottom-color: #fcfcfe;
	margin-top: 0;
	margin-bottom: -1px;
	padding-top: 4px;
	box-shadow: inset 0 2px 0 #e68b2c, inset 0 3px 0 #ffc73c;
	position: relative;
	z-index: 1;
}
${s} .g-notebook > .g-stack {
	background-color: #fcfcfe;
	border: 1px solid #919b9c;
	color: #000000;
}

/* Windows XP Luna selection highlight */
${s} .g-iconview .g-cell.selected,
${s} .g-treeview .g-row.selected {
	background-color: #316ac5;
	color: #ffffff;
}

/* Windows XP Luna 17px scrollbars (reset standard scrollbar-width/color so Blink renders ::-webkit-scrollbar) */
${s} .g-scrolledwindow,
${s} .g-textview,
${s} .g-scrolledwindow *,
${s} * {
	scrollbar-width: auto;
	scrollbar-color: auto;
}
${s} ::-webkit-scrollbar {
	width: 17px;
	height: 17px;
}
${s} ::-webkit-scrollbar-track:vertical {
	background: linear-gradient(to right, #f3f1ea 0%, #f9f8f4 50%, #f1efe8 100%);
	border-left: 1px solid #e4e1d6;
}
${s} ::-webkit-scrollbar-track:horizontal {
	background: linear-gradient(to bottom, #f3f1ea 0%, #f9f8f4 50%, #f1efe8 100%);
	border-top: 1px solid #e4e1d6;
}
${s} ::-webkit-scrollbar-thumb:vertical {
	background:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'%3E%3Cpath fill='%23ffffff' d='M1 1h7v1H1zm0 3h7v1H1zm0 3h7v1H1z'/%3E%3Cpath fill='%238aaee0' d='M1 2h7v1H1zm0 3h7v1H1zm0 3h7v1H1z'/%3E%3C/svg%3E") center / 9px 9px no-repeat,
		linear-gradient(to right, #d8e7fc 0%, #c8d8f8 45%, #b1caf5 100%);
	border: 1px solid #7ea4dc;
	border-radius: 2px;
	box-shadow: inset 1px 1px 0 rgba(255, 255, 255, 0.75);
}
${s} ::-webkit-scrollbar-thumb:horizontal {
	background:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'%3E%3Cpath fill='%23ffffff' d='M1 1h1v7H1zm3 0h1v7H4zm3 0h1v7H7z'/%3E%3Cpath fill='%238aaee0' d='M2 1h1v7H2zm3 0h1v7H5zm3 0h1v7H8z'/%3E%3C/svg%3E") center / 9px 9px no-repeat,
		linear-gradient(to bottom, #d8e7fc 0%, #c8d8f8 45%, #b1caf5 100%);
	border: 1px solid #7ea4dc;
	border-radius: 2px;
	box-shadow: inset 1px 1px 0 rgba(255, 255, 255, 0.75);
}
${s} ::-webkit-scrollbar-thumb:vertical:hover {
	background:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'%3E%3Cpath fill='%23ffffff' d='M1 1h7v1H1zm0 3h7v1H1zm0 3h7v1H1z'/%3E%3Cpath fill='%237da5dc' d='M1 2h7v1H1zm0 3h7v1H1zm0 3h7v1H1z'/%3E%3C/svg%3E") center / 9px 9px no-repeat,
		linear-gradient(to right, #e5f0ff 0%, #dcebff 45%, #bdd6fa 100%);
}
${s} ::-webkit-scrollbar-thumb:horizontal:hover {
	background:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'%3E%3Cpath fill='%23ffffff' d='M1 1h1v7H1zm3 0h1v7H4zm3 0h1v7H7z'/%3E%3Cpath fill='%237da5dc' d='M2 1h1v7H2zm3 0h1v7H5zm3 0h1v7H8z'/%3E%3C/svg%3E") center / 9px 9px no-repeat,
		linear-gradient(to bottom, #e5f0ff 0%, #dcebff 45%, #bdd6fa 100%);
}
${s} ::-webkit-scrollbar-thumb:vertical:active {
	background:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'%3E%3Cpath fill='%23e8f1ff' d='M1 1h7v1H1zm0 3h7v1H1zm0 3h7v1H1z'/%3E%3Cpath fill='%236d93cc' d='M1 2h7v1H1zm0 3h7v1H1zm0 3h7v1H1z'/%3E%3C/svg%3E") center / 9px 9px no-repeat,
		linear-gradient(to right, #9bbef2 0%, #8eb4ed 50%, #7fa8e8 100%);
}
${s} ::-webkit-scrollbar-thumb:horizontal:active {
	background:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'%3E%3Cpath fill='%23e8f1ff' d='M1 1h1v7H1zm3 0h1v7H4zm3 0h1v7H7z'/%3E%3Cpath fill='%236d93cc' d='M2 1h1v7H2zm3 0h1v7H5zm3 0h1v7H8z'/%3E%3C/svg%3E") center / 9px 9px no-repeat,
		linear-gradient(to bottom, #9bbef2 0%, #8eb4ed 50%, #7fa8e8 100%);
}
${s} ::-webkit-scrollbar-button:single-button {
	width: 17px;
	height: 17px;
	border: 1px solid #7ea4dc;
	border-radius: 2px;
	box-shadow: inset 1px 1px 0 rgba(255, 255, 255, 0.75);
}
${s} ::-webkit-scrollbar-button:single-button:vertical:decrement {
	background:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'%3E%3Cpath fill='%234d6185' d='M4.5 2L1 6h7z'/%3E%3C/svg%3E") center / 9px 9px no-repeat,
		linear-gradient(to bottom right, #dcebff 0%, #c6dcfb 45%, #a8c7f5 100%);
}
${s} ::-webkit-scrollbar-button:single-button:vertical:increment {
	background:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'%3E%3Cpath fill='%234d6185' d='M1 3h7L4.5 7z'/%3E%3C/svg%3E") center / 9px 9px no-repeat,
		linear-gradient(to bottom right, #dcebff 0%, #c6dcfb 45%, #a8c7f5 100%);
}
${s} ::-webkit-scrollbar-button:single-button:horizontal:decrement {
	background:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'%3E%3Cpath fill='%234d6185' d='M2 4.5L6 1v7z'/%3E%3C/svg%3E") center / 9px 9px no-repeat,
		linear-gradient(to bottom right, #dcebff 0%, #c6dcfb 45%, #a8c7f5 100%);
}
${s} ::-webkit-scrollbar-button:single-button:horizontal:increment {
	background:
		url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='9' height='9'%3E%3Cpath fill='%234d6185' d='M3 1v7l4-3.5z'/%3E%3C/svg%3E") center / 9px 9px no-repeat,
		linear-gradient(to bottom right, #dcebff 0%, #c6dcfb 45%, #a8c7f5 100%);
}
${s} ::-webkit-scrollbar-button:single-button:hover {
	filter: brightness(1.07);
}
${s} ::-webkit-scrollbar-button:single-button:active {
	filter: brightness(0.92);
}
${s} ::-webkit-scrollbar-corner {
	background: #ece9d8;
}
${s} .g-tooltip {
	background-color: #ffffe1;
	color: #000000;
	border: 1px solid #000000;
	border-radius: 0;
	box-shadow: 2px 2px 2px rgba(0, 0, 0, 0.25);
}
`;
	}
	if (theme === 'Redmond') {
		return `
/* Windows 9x Classic (Redmond) system tokens and crisp non-antialiased typography */
${s} {
	--vgtk-color-theme_bg_color: #c0c0c0;
	--vgtk-color-theme_fg_color: #000000;
	--vgtk-color-theme_base_color: #ffffff;
	--vgtk-color-theme_text_color: #000000;
	--vgtk-color-theme_selected_bg_color: #000080;
	--vgtk-color-theme_selected_fg_color: #ffffff;
	--vgtk-color-borders: #808080;
	--vgtk-color-insensitive_fg_color: #808080;
	--vgtk-color-menu_bg: #c0c0c0;
	--vgtk-font-family: Tahoma, "MS Sans Serif", "Open Sans", sans-serif;
	--vgtk-font-size: 11px;
	font-family: Tahoma, "MS Sans Serif", "Open Sans", sans-serif;
	font-size: 11px;
	line-height: 14px;
	-webkit-font-smoothing: none;
	-moz-osx-font-smoothing: unset;
	font-smooth: never;
	text-rendering: optimizeSpeed;
}
${s} * {
	-webkit-font-smoothing: none;
	-moz-osx-font-smoothing: unset;
	font-smooth: never;
	text-rendering: optimizeSpeed;
}
${s} .sidebar,
${s} .g-scrolledwindow.sidebar,
${s} .g-paned .sidebar {
	border-width: 1px;
	border-color: #808080;
	border-top-width: 1px;
	border-top-color: #808080;
}
${s} .g-scrolledwindow.frame,
${s} .g-scrolledwindow > .g-viewport.frame {
	border: 1px solid #808080;
	box-shadow: inset 1px 1px 0 #404040, inset -1px -1px 0 #ffffff;
}
${s} .g-entry,
${s} .g-spinbutton.horizontal {
	border: 1px solid #808080;
	border-radius: 0;
	background-color: #ffffff;
	color: #000000;
	box-shadow: inset 1px 1px 0 #404040, inset -1px -1px 0 #dfdfdf;
}
${s} .g-menubar {
	background-color: #c0c0c0;
	color: #000000;
	border-bottom: 1px solid #808080;
	min-height: 20px;
}
${s} .g-menubar > .g-menuitem:not([hidden]):not([aria-disabled="true"]):is(:hover, [data-vgtk-menu-selected]),
${s} .g-menu > .g-menuitem:not([hidden]):not([aria-disabled="true"]):is(:hover, [data-vgtk-menu-selected], :focus-visible) {
	background-color: #000080;
	color: #ffffff;
}
${s}.vgtk-menu-surface > .g-menu,
${s} .g-menu {
	background-color: #c0c0c0;
	color: #000000;
	border: 1px solid #404040;
	border-top-color: #dfdfdf;
	border-left-color: #dfdfdf;
	border-radius: 0;
	padding: 2px;
	box-shadow: inset 1px 1px 0 #ffffff, inset -1px -1px 0 #808080;
}
`;
	}
	return '';
}
