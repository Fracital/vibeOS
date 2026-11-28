// xfce4-docklike-plugin 0.5.1, src/Theme.cpp and Theme.hpp. GPL-3.0-or-later.
// Theme::load builds a GtkCssProvider for the screen: the theme colors,
// then $XDG_CONFIG_*/xfce4-docklike-plugin/gtk.css or DEFAULT_THEME. The
// worker reads the file; the view resolves the GtkMenu colors and applies
// DEFAULT_THEME's rules to the popup window. vgtk has no GtkCssProvider, so
// a user gtk.css is read and reported but not applied.
import type { FileSystem } from '../../../../vgtk/platform/index.ts';
import { resourceLookupConfig } from './settings.ts';

export const DEFAULT_THEME = '.xfce-docklike-window .menu { margin: 0px; padding: 0px; border: 0px; background-color: @menu_bgcolor; }\n'
	+ '.xfce-docklike-window .menu_item grid { margin: 0px; padding:4px; }\n'
	+ '.xfce-docklike-window .menu_item .preview { margin:2px 0px }\n'
	+ '.xfce-docklike-window .hover_menu_item { background-color: alpha(@menu_item_color_hover, 0.2); }\n';

// the file part of Theme::load: null when DEFAULT_THEME applies. An
// existing file that fopen cannot open falls back too; an empty one does not.
export async function loadThemeFile(fs: Pick<FileSystem, 'stat' | 'readFile'>, env: Readonly<Record<string, string>>): Promise<string | null> {
	const filename = await resourceLookupConfig(fs, env, 'xfce4-docklike-plugin/gtk.css');

	if (filename !== null) {
		try {
			return new TextDecoder().decode(await fs.readFile(filename));
		} catch {
			return null; // fopen failed
		}
	}
	return null; // No file
}

// get_theme_colors: the @define-color block, with the indicator colors
// replaced by the menu text color under indicatorColorFromTheme
export function themeColors(colors: { menuBg: string; itemLabel: string; itemLabelHover: string; itemBgHover: string; indicatorColor: string; inactiveColor: string }, fromTheme: boolean): string {
	let { indicatorColor, inactiveColor } = colors;
	if (fromTheme) {
		indicatorColor = colors.itemLabel;
		inactiveColor = colors.itemLabel;
	}
	let css = '@define-color menu_bgcolor ' + colors.menuBg + ';\n';
	css += '@define-color menu_item_color ' + colors.itemLabel + ';\n';
	css += '@define-color menu_item_color_hover ' + colors.itemLabelHover + ';\n';
	css += '@define-color menu_item_bgcolor_hover ' + colors.itemBgHover + ';\n';
	css += '@define-color active_indicator_color ' + indicatorColor + ';\n';
	css += '@define-color inactive_indicator_color ' + inactiveColor + ';\n';
	return css;
}
