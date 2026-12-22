// Browser implementation of XFCE-like channel settings, not a native Xfconf binding.
// Every property has a fixed type and validator. Unknown persisted keys are ignored.

export const xfconfStorageKey = 'vibeos.xfconf.v1';
export const xfconfLegacyStorageKey = 'vibeos.xfconf.v0';
export const xfconfVersion = 1;

// Installed xfwm4 themes: the vibeOS CSS themes, the vendored Arc variants (themes/arc/),
// and the packed upstream xfwm4-themes + Greybird + Daloa/Kokodi/Moheli (themes/xfwm4-themes.pack.gz).
export const xfwmPackedThemeNames = [
	'Adept', 'Agua', 'Agualemon', 'Alternate', 'Atlanta', 'Atlanta2', 'B5', 'B6', 'BBS', 'Basix',
	'Beastie', 'Biz', 'Blackwall', 'Buzz', 'Chicago95', 'Coldsteel', 'Coolclean', 'Crux', 'Cruxish', 'Curve', 'Daloa',
	'Default-4.0', 'Default-4.2', 'Default-4.4', 'Default-4.6', 'Default-4.8', 'Defcon-IV', 'Eazel-blue', 'Elberg', 'Exocet', 'Fbx',
	'Fluent', 'Fluent-Dark', 'G2', 'Galaxy', 'Gaudy', 'Gelly', 'Gnububble', 'Gorilla', 'Greybird', 'Greybird-dark', 'Gtk', 'Iceg',
	'Kde', 'Kde1', 'Keramik', 'Kindaker', 'Kleanux', 'Kokodi', 'Koynacity', 'LineArt', 'Linea', 'Meenee',
	'Metabox', 'Microcurve', 'Microdeck', 'Microdeck2', 'Microdeck3', 'Microgui', 'Mofit', 'Moheli', 'Next', 'Ops',
	'Opta', 'Oroborus', 'Perl', 'Pills', 'Piranha', 'Platinum', 'Prune', 'Quiet-purple', 'Quinx', 'R9X',
	'Redmond', 'RedmondXP', 'Retro', 'Sassandra', 'Silverado', 'Slick', 'Slimline', 'Smallscreen', 'Smoothwall', 'Stoneage',
	'Symphony', 'Synthetic', 'TUX', 'Tabs', 'Tgc', 'Tgc-large', 'Therapy', 'Today', 'Totem', 'Trench',
	'Triviality', 'Tubular', 'Tyrex', 'Variation', 'Wallis', 'Waza', 'Wildbush', 'Windows-10', 'Windows-7', 'Windows-8.1', 'Xfce',
] as const;
export const xfwmThemeNames = [
	'Default',
	'Arc', 'Arc-Dark', 'Arc-Dark-solid', 'Arc-Darker', 'Arc-Darker-solid', 'Arc-Lighter',
	'Dark', 'Light',
	...xfwmPackedThemeNames,
] as const;
export type XfwmThemeName = (typeof xfwmThemeNames)[number];

// The xfwm4 channel: every option of xfwm4 4.20 src/settings.c (loadSettings ())
// that the window manager reads from Xfconf, with its GValue type and the
// value of xfwm4's own defaults file, where vibeOS keeps upstream's. The
// vibeOS look differs in theme, title_font, title_alignment, button_layout,
// snap_width and workspace_count (the original vibeOS title bar and one
// workspace). The ranges are those of the dialogs' adjustments and of the
// CLAMP () calls in xfwm4's cb_xfwm4_channel_property_changed ().
const xfwmBooleanDefaults = {
	'/general/borderless_maximize': true,
	'/general/box_move': false,
	'/general/box_resize': false,
	'/general/click_to_focus': true,
	'/general/cycle_apps_only': false,
	'/general/cycle_draw_frame': true,
	'/general/cycle_raise': false,
	'/general/cycle_hidden': true,
	'/general/cycle_minimum': true,
	'/general/cycle_minimized': false,
	'/general/cycle_preview': true,
	'/general/cycle_workspaces': false,
	'/general/focus_hint': true,
	'/general/focus_new': true,
	'/general/full_width_title': true,
	'/general/horiz_scroll_opacity': false,
	'/general/mousewheel_rollup': true,
	'/general/prevent_focus_stealing': false,
	'/general/raise_on_click': true,
	'/general/raise_on_focus': false,
	'/general/raise_with_any_button': true,
	'/general/repeat_urgent_blink': false,
	'/general/restore_on_move': true,
	'/general/scroll_workspaces': true,
	'/general/show_app_icon': false,
	'/general/show_dock_shadow': true,
	'/general/show_frame_shadow': true,
	'/general/show_popup_shadow': false,
	'/general/snap_resist': false,
	'/general/snap_to_border': true,
	'/general/snap_to_windows': false,
	'/general/sync_to_vblank': false,
	'/general/tile_on_move': true,
	'/general/titleless_maximize': false,
	'/general/toggle_workspaces': false,
	'/general/unredirect_overlays': true,
	'/general/urgent_blink': false,
	'/general/use_compositing': true,
	'/general/wrap_cycle': true,
	'/general/wrap_layout': true,
	'/general/wrap_windows': true,
	'/general/wrap_workspaces': false,
	'/general/zoom_desktop': true,
	'/general/zoom_pointer': true,
} as const satisfies Record<string, boolean>;
// default, lowest, highest
const xfwmIntegerSpecs = {
	'/general/button_offset': [0, 0, 64],
	'/general/button_spacing': [0, 0, 64],
	'/general/cycle_tabwin_mode': [0, 0, 1],
	'/general/double_click_distance': [5, 0, 100],
	'/general/double_click_time': [250, 0, 2000],
	'/general/focus_delay': [250, 5, 2000],
	'/general/frame_border_top': [0, 0, 64],
	'/general/frame_opacity': [100, 0, 100],
	'/general/inactive_opacity': [100, 0, 100],
	'/general/margin_bottom': [0, 0, 4096],
	'/general/margin_left': [0, 0, 4096],
	'/general/margin_right': [0, 0, 4096],
	'/general/margin_top': [0, 0, 4096],
	'/general/maximized_offset': [0, -64, 64],
	'/general/move_opacity': [100, 0, 100],
	'/general/placement_ratio': [20, 0, 100],
	'/general/popup_opacity': [100, 0, 100],
	'/general/raise_delay': [250, 5, 2000],
	'/general/resize_opacity': [100, 0, 100],
	'/general/shadow_delta_height': [0, -64, 64],
	'/general/shadow_delta_width': [0, -64, 64],
	'/general/shadow_delta_x': [0, -64, 64],
	'/general/shadow_delta_y': [-3, -64, 64],
	'/general/shadow_opacity': [50, 0, 100],
	'/general/snap_width': [12, 0, 100],
	'/general/title_horizontal_offset': [0, -64, 64],
	'/general/title_vertical_offset_active': [0, -64, 64],
	'/general/title_vertical_offset_inactive': [0, -64, 64],
	'/general/workspace_count': [4, 1, 100],
	'/general/wrap_resistance': [10, 5, 100],
} as const satisfies Record<string, readonly [number, number, number]>;
// the string options with a fixed set of values: the dialogs' combo boxes
// and radio buttons (xfwm4-settings.c double_click_values, tweaks-settings.c
// modifier_list and the activate_action and placement_mode radios); the
// first value is the default
const xfwmChoiceSpecs = {
	'/general/activate_action': ['bring', 'switch', 'none'],
	'/general/double_click_action': ['maximize', 'shade', 'hide', 'fill', 'above', 'none'],
	'/general/easy_click': ['Alt', 'None', 'Control', 'Hyper', 'Meta', 'Shift', 'Super', 'Mod1', 'Mod2', 'Mod3', 'Mod4', 'Mod5'],
	'/general/placement_mode': ['center', 'mouse'],
	'/general/title_shadow_active': ['false', 'true', 'under', 'frame'],
	'/general/title_shadow_inactive': ['false', 'true', 'under', 'frame'],
	'/general/vblank_mode': ['auto', 'off', 'glx', 'xpresent'],
} as const satisfies Record<string, readonly string[]>;
type XfwmBooleans = {-readonly [K in keyof typeof xfwmBooleanDefaults]: boolean};
type XfwmIntegers = {-readonly [K in keyof typeof xfwmIntegerSpecs]: number};
type XfwmChoices = {-readonly [K in keyof typeof xfwmChoiceSpecs]: (typeof xfwmChoiceSpecs)[K][number]};
export interface XfwmChannel extends XfwmBooleans, XfwmIntegers, XfwmChoices {
	'/general/theme': XfwmThemeName;
	'/general/title_font': string;
	'/general/title_alignment': 'left' | 'center' | 'right';
	'/general/button_layout': string;
	// the names xfsettingsd's workspaces helper publishes; empty while unset
	'/general/workspace_names': readonly string[];
	// vibeOS: the opacity of every window, not an xfwm4 option
	'/general/opacity': number;
}
// the xfwm4 options xfwm4 itself writes into the channel at startup when
// they are missing (loadXfconfData (): every option its defaults file has);
// the margins and the workspace names have no default there
export const xfwmSeededPaths: readonly string[] = Object.freeze([
	...Object.keys(xfwmBooleanDefaults),
	...Object.keys(xfwmIntegerSpecs).filter((path) => !path.startsWith('/general/margin_')),
	...Object.keys(xfwmChoiceSpecs),
	'/general/theme', '/general/title_font', '/general/title_alignment', '/general/button_layout',
]);
const validWorkspaceName = (value: unknown): boolean =>
	typeof value === 'string' && value.length <= 128 && !/[\u0000-\u001f\u007f]/.test(value);
const validateXfwm = (path: string, value: unknown): boolean | null => {
	if(own(xfwmBooleanDefaults, path))return typeof value === 'boolean';
	if(own(xfwmIntegerSpecs, path)){
		const [, min, max] = xfwmIntegerSpecs[path as keyof typeof xfwmIntegerSpecs];
		return finiteRange(value, min, max, true);
	}
	if(own(xfwmChoiceSpecs, path))return enumValue(value, xfwmChoiceSpecs[path as keyof typeof xfwmChoiceSpecs]);
	switch(path){
		case '/general/theme': return enumValue(value,xfwmThemeNames);
		case '/general/title_font': return validWorkspaceName(value) && (value as string).trim().length > 0;
		case '/general/title_alignment': return enumValue(value,['left','center','right']);
		case '/general/button_layout': return validButtonLayout(value);
		case '/general/workspace_names': return Array.isArray(value) && value.length <= 100 && value.every(validWorkspaceName);
		case '/general/opacity': return finiteRange(value,0.2,1);
	}
	return null;
};

// xfce4-panel keeps one property tree per panel window and per plugin
// instance, like upstream /panels/panel-N and /plugins/plugin-N.
export type XfconfAtom = string | number | boolean | readonly number[] | readonly string[];
export interface XfcePanelWindowProperties {
	position: string;
	mode: number;
	size: number;
	'icon-size': number;
	length: number;
	'length-adjust': boolean;
	nrows: number;
	'position-locked': boolean;
	'autohide-behavior': number;
	'enable-struts': boolean;
	'keep-below': boolean;
	'enter-opacity': number;
	'leave-opacity': number;
	'background-style': number;
	'background-rgba': string;
	'background-image': string;
	'span-monitors': boolean;
	'output-name': string;
	'plugin-ids': readonly number[];
}
type XfcePanelWindowTree = {
	[K in keyof XfcePanelWindowProperties as `/panels/panel-${number}/${K & string}`]: XfcePanelWindowProperties[K];
};
export interface XfcePanelChannel extends XfcePanelWindowTree {
	'/panels': readonly number[];
	'/plugins/plugin-1/button-icon': string;
	'/plugins/plugin-1/button-title': string;
	'/plugins/plugin-1/show-button-title': boolean;
	'/plugins/plugin-1/show-generic-names': boolean;
	'/plugins/plugin-1/show-menu-icons': boolean;
	'/plugins/plugin-1/show-tooltips': boolean;
	'/plugins/plugin-1/custom-menu': boolean;
	'/plugins/plugin-1/custom-menu-file': string;
	[key: `/plugins/plugin-${number}`]: string;
	[key: `/plugins/plugin-${number}/${string}`]: XfconfAtom;
}

export const cursorThemeNames = [
	'Default',
	'Adwaita',
	'Kittydog-Crystal-cursors',
	'Lily-Nekosenin',
	'Sweet-cursors',
	'WhiteSur-cursors',
] as const;
export const acceptedCursorThemeNames = [
	...cursorThemeNames,
	'default',
	'kittydog',
	'tango',
	'system',
] as const;
export type CursorThemeName = (typeof acceptedCursorThemeNames)[number];

export interface PointersChannel {
	'/Virtual_core_pointer/Enabled': boolean;
	'/Virtual_core_pointer/RightHanded': boolean;
	'/Virtual_core_pointer/ReverseScrolling': boolean;
	'/Virtual_core_pointer/Acceleration': number;
	'/Virtual_core_pointer/Threshold': number;
	'/Touchpad/Enabled': boolean;
	'/Touchpad/RightHanded': boolean;
	'/Touchpad/ReverseScrolling': boolean;
	'/Touchpad/Acceleration': number;
	'/Touchpad/Threshold': number;
}

export interface XfconfSchema {
	xsettings: {
		'/Net/ThemeName': string;
		'/Net/IconThemeName': string;
		'/Gtk/FontName': string;
		'/Gtk/MonospaceFontName': string;
		'/Xft/Antialias': number;
		'/Xft/Hinting': number;
		'/Xft/HintStyle': 'hintnone' | 'hintslight' | 'hintmedium' | 'hintfull';
		'/Xft/RGBA': 'none' | 'rgb' | 'bgr' | 'vrgb' | 'vbgr';
		'/Xft/DPI': number;
		'/Xfce/LastCustomDPI': number;
		'/Xfce/SyncThemes': boolean;
		'/Gtk/ButtonImages': boolean;
		'/Gtk/MenuImages': boolean;
		'/Gtk/CanChangeAccels': boolean;
		'/Gtk/DialogsUseHeader': boolean;
		'/Net/EnableEventSounds': boolean;
		'/Net/EnableInputFeedbackSounds': boolean;
		'/Gdk/WindowScalingFactor': number;
		'/Vibeos/RenderAtScreenResolution': boolean;
		'/Gtk/CursorThemeName': CursorThemeName;
		'/Gtk/CursorThemeSize': number;
		'/Mouse/Speed': number;
		'/Net/DndDragThreshold': number;
		'/Net/DoubleClickTime': number;
		'/Net/DoubleClickDistance': number;
	};
	pointers: PointersChannel;
	xfwm4: XfwmChannel;
	'xfce4-panel': XfcePanelChannel;
	xfdesktop: {
		'/backdrop/screen0/monitor0/workspace0/last-image': string;
		'/backdrop/screen0/monitor0/workspace0/color': string;
		'/backdrop/single-workspace-mode': boolean;
		'/desktop-icons/style': 'none' | 'normal' | 'minimal';
		'/desktop-icons/icon-size': number;
		'/desktop-icons/show-home': boolean;
	};
	'xfce4-keyboard-shortcuts': {
		'/general/enabled': boolean;
		'/commands/launch-terminal': string;
		'/commands/launch-browser': string;
		'/commands/show-desktop': string;
		'/commands/close-window': string;
		'/commands/switch-window': string;
		'/commands/maximize-window': string;
		'/commands/screenshot': string;
		'/commands/next-workspace': string;
		'/commands/custom/open-terminal': string;
		'/commands/custom/open-browser': string;
		'/commands/custom/open-settings': string;
		'/commands/custom/show-applications': string;
		'/commands/custom/show-whisker-menu': string;
		'/commands/custom/popup-applications-menu': string;
		'/commands/custom/desktop-menu': string;
		'/commands/custom/window-close': string;
		'/commands/custom/window-minimize': string;
		'/commands/custom/window-maximize': string;
		'/commands/custom/window-cycle': string;
	};
}

export type XfconfChannel = keyof XfconfSchema;
export type XfconfPath<C extends XfconfChannel> = keyof XfconfSchema[C] & string;
export type XfconfValue<C extends XfconfChannel, P extends XfconfPath<C>> = XfconfSchema[C][P];
export type ShortcutAction = Exclude<XfconfPath<'xfce4-keyboard-shortcuts'>, '/general/enabled'>;
export type XfconfSource = 'local' | 'storage' | 'reset';
export interface XfconfChange {
	channel: XfconfChannel;
	path: string;
	value: XfconfAtom;
	previous: XfconfAtom;
	source: XfconfSource;
}
export interface XfconfSubscription {
	channel?: XfconfChannel;
	path?: string;
}
export type XfconfListener = (change: XfconfChange) => void;

export const xfconfDefaults: Readonly<{[C in XfconfChannel]: Readonly<XfconfSchema[C]>}> = {
	xsettings: {
		'/Net/ThemeName': 'vibeOS Classic',
		'/Net/IconThemeName': 'Tango',
		'/Gtk/FontName': 'Noto Sans 9',
		'/Gtk/MonospaceFontName': 'Noto Sans Mono 9',
		'/Xft/Antialias': -1,
		'/Xft/Hinting': -1,
		'/Xft/HintStyle': 'hintnone',
		'/Xft/RGBA': 'none',
		'/Xft/DPI': 96,
		'/Xfce/LastCustomDPI': -1,
		'/Xfce/SyncThemes': false,
		'/Gtk/ButtonImages': true,
		'/Gtk/MenuImages': true,
		'/Gtk/CanChangeAccels': false,
		'/Gtk/DialogsUseHeader': false,
		'/Net/EnableEventSounds': false,
		'/Net/EnableInputFeedbackSounds': false,
		'/Gdk/WindowScalingFactor': 1,
		'/Vibeos/RenderAtScreenResolution': true,
		'/Gtk/CursorThemeName': 'Kittydog-Crystal-cursors',
		'/Gtk/CursorThemeSize': 24,
		'/Mouse/Speed': 1,
		'/Net/DndDragThreshold': 8,
		'/Net/DoubleClickTime': 400,
		'/Net/DoubleClickDistance': 5,
	},
	pointers: {
		'/Virtual_core_pointer/Enabled': true,
		'/Virtual_core_pointer/RightHanded': true,
		'/Virtual_core_pointer/ReverseScrolling': false,
		'/Virtual_core_pointer/Acceleration': 2,
		'/Virtual_core_pointer/Threshold': 4,
		'/Touchpad/Enabled': true,
		'/Touchpad/RightHanded': true,
		'/Touchpad/ReverseScrolling': false,
		'/Touchpad/Acceleration': 2,
		'/Touchpad/Threshold': 4,
	},
	xfwm4: {
		...xfwmBooleanDefaults,
		...(Object.fromEntries(Object.entries(xfwmIntegerSpecs).map(([path, [fallback]]) => [path, fallback])) as XfwmIntegers),
		...(Object.fromEntries(Object.entries(xfwmChoiceSpecs).map(([path, [fallback]]) => [path, fallback])) as XfwmChoices),
		'/general/theme': 'Default',
		'/general/title_font': 'Noto Sans Bold 9',
		'/general/title_alignment': 'left',
		'/general/button_layout': 'O|SHMC',
		'/general/workspace_names': Object.freeze([] as string[]),
		'/general/opacity': 1,
	},
	'xfce4-panel': {
		// upstream xfce4-panel migrate/default.xml (configver 2), the layout the
		// native panel starts with: panel-1 across the top, panel-2 a dock at the
		// bottom that hides intelligently
		'/panels': Object.freeze([1, 2]),
		'/panels/panel-1/position': 'p=6;x=0;y=0',
		'/panels/panel-1/mode': 0,
		'/panels/panel-1/size': 26,
		'/panels/panel-1/icon-size': 16,
		'/panels/panel-1/length': 100,
		'/panels/panel-1/length-adjust': true,
		'/panels/panel-1/nrows': 1,
		'/panels/panel-1/position-locked': true,
		'/panels/panel-1/autohide-behavior': 0,
		'/panels/panel-1/enable-struts': true,
		'/panels/panel-1/keep-below': false,
		'/panels/panel-1/enter-opacity': 100,
		'/panels/panel-1/leave-opacity': 100,
		'/panels/panel-1/background-style': 0,
		'/panels/panel-1/background-rgba': '#1c1c1c',
		'/panels/panel-1/background-image': '',
		'/panels/panel-1/span-monitors': false,
		'/panels/panel-1/output-name': '',
		'/panels/panel-1/plugin-ids': Object.freeze([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]),
		'/panels/panel-2/position': 'p=10;x=0;y=0',
		'/panels/panel-2/mode': 0,
		'/panels/panel-2/size': 48,
		'/panels/panel-2/icon-size': 0,
		'/panels/panel-2/length': 1,
		'/panels/panel-2/length-adjust': true,
		'/panels/panel-2/nrows': 1,
		'/panels/panel-2/position-locked': true,
		'/panels/panel-2/autohide-behavior': 1,
		'/panels/panel-2/enable-struts': true,
		'/panels/panel-2/keep-below': false,
		'/panels/panel-2/enter-opacity': 100,
		'/panels/panel-2/leave-opacity': 100,
		'/panels/panel-2/background-style': 0,
		'/panels/panel-2/background-rgba': '#1c1c1c',
		'/panels/panel-2/background-image': '',
		'/panels/panel-2/span-monitors': false,
		'/panels/panel-2/output-name': '',
		'/panels/panel-2/plugin-ids': Object.freeze([11, 12, 13, 14, 15, 16, 17, 18]),
		'/plugins/plugin-1': 'applicationsmenu',
		'/plugins/plugin-2': 'docklike',
		'/plugins/plugin-2/grouping': true,
		'/plugins/plugin-3': 'separator',
		'/plugins/plugin-3/expand': true,
		'/plugins/plugin-3/style': 0,
		'/plugins/plugin-4': 'pager',
		'/plugins/plugin-4/miniature-view': true,
		'/plugins/plugin-4/wrap-workspaces': true,
		'/plugins/plugin-5': 'separator',
		'/plugins/plugin-5/style': 0,
		'/plugins/plugin-6': 'systray',
		'/plugins/plugin-6/square-icons': true,
		'/plugins/plugin-7': 'separator',
		'/plugins/plugin-7/style': 0,
		'/plugins/plugin-8': 'clock',
		'/plugins/plugin-9': 'separator',
		'/plugins/plugin-9/style': 0,
		'/plugins/plugin-10': 'actions',
		'/plugins/plugin-11': 'showdesktop',
		'/plugins/plugin-12': 'separator',
		'/plugins/plugin-13': 'launcher',
		'/plugins/plugin-13/items': Object.freeze(['xfce4-terminal-emulator.desktop']),
		'/plugins/plugin-14': 'launcher',
		'/plugins/plugin-14/items': Object.freeze(['xfce4-file-manager.desktop']),
		'/plugins/plugin-15': 'launcher',
		'/plugins/plugin-15/items': Object.freeze(['xfce4-web-browser.desktop']),
		'/plugins/plugin-16': 'launcher',
		'/plugins/plugin-16/items': Object.freeze(['xfce4-appfinder.desktop']),
		'/plugins/plugin-17': 'separator',
		'/plugins/plugin-18': 'directorymenu',
		'/plugins/plugin-1/button-icon': 'applications-button.png',
		'/plugins/plugin-1/button-title': 'Applications',
		'/plugins/plugin-1/show-button-title': true,
		'/plugins/plugin-1/show-generic-names': false,
		'/plugins/plugin-1/show-menu-icons': true,
		'/plugins/plugin-1/show-tooltips': true,
		'/plugins/plugin-1/custom-menu': false,
		'/plugins/plugin-1/custom-menu-file': '',
	},
	xfdesktop: {
		'/backdrop/screen0/monitor0/workspace0/last-image': "/wallpapers/darcy/darcy's%20room.jpeg",
		'/backdrop/screen0/monitor0/workspace0/color': '#1e79d4',
		'/backdrop/single-workspace-mode': true,
		'/desktop-icons/style': 'normal',
		'/desktop-icons/icon-size': 48,
		'/desktop-icons/show-home': true,
	},
	'xfce4-keyboard-shortcuts': {
		'/general/enabled': true,
		'/commands/launch-terminal': 'Ctrl+Alt+T',
		'/commands/launch-browser': 'Ctrl+Alt+B',
		'/commands/show-desktop': 'Meta+D',
		'/commands/close-window': 'Alt+F4',
		'/commands/switch-window': 'Alt+Tab',
		'/commands/maximize-window': 'Alt+F10',
		'/commands/screenshot': 'PrintScreen',
		'/commands/next-workspace': 'Ctrl+Alt+Right',
		'/commands/custom/open-terminal': '',
		'/commands/custom/open-browser': '',
		'/commands/custom/open-settings': '',
		'/commands/custom/show-applications': '',
		// unbound, as on XFCE, where Whisker Menu is not on the default panel
		'/commands/custom/show-whisker-menu': '',
		// the commands libxfce4ui 4.20's xfce4-keyboard-shortcuts.xml binds:
		// <Alt>F1 xfce4-popup-applicationsmenu, <Primary>Escape xfdesktop --menu
		'/commands/custom/popup-applications-menu': 'Alt+F1',
		'/commands/custom/desktop-menu': 'Ctrl+Escape',
		'/commands/custom/window-close': '',
		'/commands/custom/window-minimize': '',
		'/commands/custom/window-maximize': '',
		'/commands/custom/window-cycle': '',
	},
};

type FlatValues = Partial<{[C in XfconfChannel]: Record<string, unknown>}>;
interface SavedDocument {
	version: 1;
	values: FlatValues;
}
const channels = Object.keys(xfconfDefaults) as XfconfChannel[];
for(const channel of channels)Object.freeze(xfconfDefaults[channel]);
Object.freeze(xfconfDefaults);
const own = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);
const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);
const finiteRange = (value: unknown, min: number, max: number, integer = false): value is number =>
	typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max && (!integer || Number.isInteger(value));
const safeLabel = (value: unknown, max = 80): value is string =>
	typeof value === 'string' && value.length > 0 && value.length <= max && /^[\p{L}\p{N} _.-]+$/u.test(value);
const enumValue = (value: unknown, options: readonly string[]): value is string =>
	typeof value === 'string' && options.includes(value);
// xfwm4 button layout letters (src/frame.c getButtonFromLetter): each button at most once,
// exactly one title separator.
export const validButtonLayout = (value: unknown): value is string =>
	typeof value === 'string' && /^[OTSHMC|]{1,7}$/.test(value) &&
	value.split('|').length === 2 && new Set(value).size === value.length;
export const validApplicationsMenuIcon = (value: unknown): value is string => {
	if(typeof value !== 'string' || value.length < 1 || value.length > 320 || value !== value.trim())return false;
	if(value === 'applications-button.png')return true;
	if(/^(?:\/tango\/)?(?:actions|apps|categories|devices|emblems|mimetypes|places|status)\/(?:16|22|24|32|48|64|128)\/[a-zA-Z0-9_-]+\.png$/.test(value))return true;
	try{
		const url = new URL(value);
		return url.protocol === 'https:' && url.hostname.length > 0 && !url.username &&
			!url.password && !url.hash && !/[\u0000-\u001f\u007f]/.test(value);
	}catch{return false;}
};
// xfce4-panel dynamic property tree. Panel windows created after the first
// one start from the PanelWindow GObject defaults (panel-window.c and
// panel-base-window.c), like panel_application_new_window().
export const panelPluginTypes = ['applicationsmenu', 'docklike', 'clock', 'showdesktop', 'directorymenu',
	'separator', 'launcher', 'tasklist', 'pager', 'actions', 'systray'] as const;
export type PanelPluginTypeName = typeof panelPluginTypes[number];
export const panelActionNames = ['separator', 'logout-dialog', 'logout', 'switch-user', 'lock-screen',
	'hibernate', 'hybrid-sleep', 'suspend', 'restart', 'shutdown'] as const;
// actions_plugin_default_array() in plugins/actions/actions.c.
export const panelActionDefaults: readonly string[] = Object.freeze(['+lock-screen', '+switch-user', '+separator',
	'+suspend', '-hibernate', '-hybrid-sleep', '-separator', '+shutdown', '-restart', '+separator', '+logout']);
export const panelWindowDefaults: Readonly<XfcePanelWindowProperties> = Object.freeze({
	position: 'p=0;x=100;y=30', mode: 0, size: 48, 'icon-size': 0, length: 10, 'length-adjust': true,
	nrows: 1, 'position-locked': false, 'autohide-behavior': 0, 'enable-struts': true, 'keep-below': false,
	'enter-opacity': 100, 'leave-opacity': 100, 'background-style': 0, 'background-rgba': '#1c1c1c',
	'background-image': '', 'span-monitors': false, 'output-name': '', 'plugin-ids': Object.freeze([] as number[]),
});
const isBoolean = (value: unknown): boolean => typeof value === 'boolean';
const unsignedRange = (min: number, max: number) => (value: unknown): boolean => finiteRange(value,min,max,true);
const uniqueIds = (value: unknown, max: number): boolean => Array.isArray(value) && value.length <= max &&
	value.every(item => finiteRange(item,0,9999,true)) && new Set(value).size === value.length;
const validPanelColor = (value: unknown): boolean => typeof value === 'string' && /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/.test(value);
export const validPanelBackgroundImage = (value: unknown): value is string => {
	if(value === '')return true;
	if(typeof value !== 'string' || value.length > 320)return false;
	if(/^wallpapers\/[\w-]+\.png$/.test(value))return true;
	return validApplicationsMenuIcon(value) && value.startsWith('https://');
};
// Launcher items are application menu labels or hyperlinks, standing in for
// upstream's per-plugin .desktop files.
export const validLauncherItem = (value: unknown): value is string => {
	if(typeof value !== 'string' || value.length < 1 || value.length > 320 || value !== value.trim())return false;
	if(/[\u0000-\u001f\u007f<>]/.test(value))return false;
	if(!/^[a-z][a-z0-9+.-]*:/i.test(value))return value.length <= 80;
	try{
		const url = new URL(value);
		return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password;
	}catch{return false;}
};
const panelWindowValidators: Readonly<{[K in keyof XfcePanelWindowProperties]: (value: unknown) => boolean}> = {
	position: value => typeof value === 'string' && /^p=(?:[0-9]|1[0-2]);x=-?\d{1,5};y=-?\d{1,5}$/.test(value),
	mode: unsignedRange(0,2),
	size: unsignedRange(16,128),
	'icon-size': unsignedRange(0,256),
	length: value => finiteRange(value,1,100),
	'length-adjust': isBoolean,
	nrows: unsignedRange(1,6),
	'position-locked': isBoolean,
	'autohide-behavior': unsignedRange(0,2),
	'enable-struts': isBoolean,
	'keep-below': isBoolean,
	'enter-opacity': unsignedRange(0,100),
	'leave-opacity': unsignedRange(0,100),
	'background-style': unsignedRange(0,2),
	'background-rgba': validPanelColor,
	'background-image': validPanelBackgroundImage,
	'span-monitors': isBoolean,
	'output-name': value => typeof value === 'string' && value.length <= 64 && /^[\w .:-]*$/.test(value),
	'plugin-ids': value => uniqueIds(value,64),
};
interface PanelPropertySpec {
	fallback: XfconfAtom;
	valid(value: unknown): boolean;
}
const spec = (fallback: XfconfAtom, valid: (value: unknown) => boolean): PanelPropertySpec => ({fallback,valid});
const flag = (fallback: boolean): PanelPropertySpec => spec(fallback,isBoolean);
// Property names, ranges and defaults from each plugin's GObject class.
const panelPluginProperties: Readonly<Partial<Record<PanelPluginTypeName, Readonly<Record<string, PanelPropertySpec>>>>> = {
	launcher: {
		items: spec(Object.freeze([] as string[]),value => Array.isArray(value) && value.length <= 64 && value.every(validLauncherItem)),
		'disable-tooltips': flag(false),
		'move-first': flag(false),
		'show-label': flag(false),
		'arrow-position': spec(0,unsignedRange(0,5)),
	},
	tasklist: {
		grouping: flag(false),
		'include-all-workspaces': flag(false),
		'flat-buttons': flag(false),
		'switch-workspace-on-unminimize': flag(true),
		'show-labels': flag(true),
		'show-only-minimized': flag(false),
		'show-wireframes': flag(false),
		'show-handle': flag(true),
		'show-tooltips': flag(true),
		'sort-order': spec(1,unsignedRange(0,4)),
		'window-scrolling': flag(true),
		'wrap-windows': flag(false),
		'middle-click': spec(0,unsignedRange(0,2)),
	},
	pager: {
		'workspace-scrolling': flag(true),
		'wrap-workspaces': flag(true),
		'miniature-view': flag(true),
		rows: spec(1,unsignedRange(1,50)),
		numbering: flag(false),
	},
	actions: {
		items: spec(panelActionDefaults,value => Array.isArray(value) && value.length <= 32 && value.every(item =>
			typeof item === 'string' && /^[+-]/.test(item) && (panelActionNames as readonly string[]).includes(item.slice(1)))),
		appearance: spec(1,unsignedRange(0,1)),
		'button-title': spec(0,unsignedRange(0,3)),
		'custom-title': spec('Session Menu',value => typeof value === 'string' && value.length <= 64 && !/[\u0000-\u001f\u007f<>]/.test(value)),
		'ask-confirmation': flag(true),
	},
	separator: {
		style: spec(1,unsignedRange(0,3)),
		expand: flag(false),
	},
	showdesktop: {
		'show-on-hover': flag(false),
		'show-tooltip': flag(true),
	},
	// plugins/systray/systray.c
	systray: {
		'square-icons': flag(false),
		'single-row': flag(false),
		'hide-new': flag(false),
		'icon-size': spec(22,unsignedRange(0,64)),
		'menu-is-primary': flag(false),
	},
};
const panelWindowPath = /^\/panels\/panel-(?:0|[1-9]\d{0,3})\/([a-z-]{1,40})$/;
const panelPluginPath = /^\/plugins\/plugin-[1-9]\d{0,3}$/;
const panelPluginPropertyPath = /^(\/plugins\/plugin-[1-9]\d{0,3})\/([a-z-]{1,40})$/;
type PanelLookup = (path: string) => unknown;
const dynamicSpec = (channel: XfconfChannel, path: string, lookup?: PanelLookup): PanelPropertySpec | null => {
	if(channel !== 'xfce4-panel')return null;
	const windowMatch = panelWindowPath.exec(path);
	if(windowMatch){
		const key = windowMatch[1] as keyof XfcePanelWindowProperties;
		return own(panelWindowValidators,key) ? spec(panelWindowDefaults[key],panelWindowValidators[key]) : null;
	}
	if(panelPluginPath.test(path))
		return spec('',value => value === '' || (panelPluginTypes as readonly unknown[]).includes(value));
	const property = panelPluginPropertyPath.exec(path);
	if(!property)return null;
	if(!lookup){
		for(const properties of Object.values(panelPluginProperties))
			if(properties && own(properties,property[2]))return properties[property[2]];
		return null;
	}
	const type = lookup(property[1]);
	const properties = typeof type === 'string' && own(panelPluginProperties,type) ?
		panelPluginProperties[type as PanelPluginTypeName] : undefined;
	return properties && own(properties,property[2]) ? properties[property[2]] : null;
};
const sameAtom = (left: unknown, right: unknown): boolean => {
	if(left === right)return true;
	if(!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length)return false;
	return left.every((item,index) => item === right[index]);
};
const freezeAtom = <T>(value: T): T => (Array.isArray(value) ? Object.freeze([...value]) as T : value);
const isChannel = (value: string): value is XfconfChannel => own(xfconfDefaults, value);
const isProperty = <C extends XfconfChannel>(channel: C, path: string): path is XfconfPath<C> =>
	own(xfconfDefaults[channel], path) || dynamicSpec(channel,path) !== null;

const modifiers = ['Ctrl', 'Alt', 'Shift', 'Meta'] as const;
const modifierAliases: Record<string, string> = {
	ctrl: 'Ctrl', control: 'Ctrl', alt: 'Alt', option: 'Alt',
	shift: 'Shift', meta: 'Meta', super: 'Meta', win: 'Meta', cmd: 'Meta', command: 'Meta',
};
const namedKeys: Record<string, string> = {
	space: 'Space', tab: 'Tab', enter: 'Enter', return: 'Enter', escape: 'Escape', esc: 'Escape',
	backspace: 'Backspace', delete: 'Delete', insert: 'Insert', home: 'Home', end: 'End',
	pageup: 'PageUp', pagedown: 'PageDown', left: 'Left', right: 'Right', up: 'Up',
	down: 'Down', printscreen: 'PrintScreen', print: 'PrintScreen',
	plus: 'Plus', minus: 'Minus', comma: 'Comma', period: 'Period',
};

// Canonical names use browser KeyboardEvent.key terminology where practical.
// Empty string disables a shortcut. A plain printable key is never a shortcut.
export const normalizeShortcut = (input: string): string => {
	if(typeof input !== 'string' || input.length > 100)throw new TypeError('Invalid shortcut');
	if(input.trim() === '')return '';
	const tokens = input.trim().split('+').map(token => token.trim());
	if(tokens.some(token => !token))throw new TypeError('Invalid shortcut syntax');
	const selected = new Set<string>();
	let key = '';
	for(const token of tokens){
		const lower = token.toLowerCase();
		const modifier = modifierAliases[lower];
		if(modifier){
			if(selected.has(modifier))throw new TypeError('Repeated shortcut modifier');
			selected.add(modifier);
			continue;
		}
		if(key)throw new TypeError('A shortcut must have exactly one key');
		if(/^[a-z0-9]$/i.test(token))key = token.toUpperCase();
		else if(/^f(?:[1-9]|1\d|2[0-4])$/i.test(token))key = 'F' + token.slice(1);
		else key = namedKeys[lower] ?? '';
		if(!key)throw new TypeError('Unsupported shortcut key');
	}
	if(!key)throw new TypeError('Missing shortcut key');
	const modifierList = modifiers.filter(modifier => selected.has(modifier));
	if(modifierList.length === 0 && !(/^F(?:[1-9]|1[0-2])$/.test(key) || key === 'PrintScreen'))
		throw new TypeError('Shortcut must contain a modifier');
	if(modifierList.length === 1 && modifierList[0] === 'Shift' && !/^F(?:[1-9]|1[0-2])$/.test(key))
		throw new TypeError('Shift alone cannot bind a printable shortcut');
	const canonical = [...modifierList, key].join('+');
	const systemModifiers = modifierList.filter(value => value !== 'Shift');
	if(systemModifiers.length === 1 && systemModifiers[0] === 'Ctrl' &&
		['W', 'T', 'N', 'L', 'R', 'Tab', 'PageUp', 'PageDown'].includes(key))
		throw new TypeError('Shortcut reserved for browser navigation');
	return canonical;
};

const validate = (channel: XfconfChannel, path: string, value: unknown, lookup?: PanelLookup): boolean => {
	if(!isProperty(channel,path))return false;
	if(channel === 'xfce4-keyboard-shortcuts'){
		if(path === '/general/enabled')return typeof value === 'boolean';
		if(typeof value !== 'string')return false;
		try{return normalizeShortcut(value) === value;}catch{return false;}
	}
	if(channel === 'xsettings'){
		switch(path){
			case '/Net/ThemeName': case '/Net/IconThemeName': case '/Gtk/FontName':
			case '/Gtk/MonospaceFontName': return safeLabel(value);
			// xfce4-settings uses -1 for "not set" and an adjustment of 48 to 1000 DPI.
			case '/Xft/DPI': case '/Xfce/LastCustomDPI': return value === -1 || finiteRange(value,48,1000,true);
			case '/Xft/Antialias': case '/Xft/Hinting': return value === -1 || value === 0 || value === 1;
			case '/Xft/HintStyle': return enumValue(value,['hintnone','hintslight','hintmedium','hintfull']);
			case '/Xft/RGBA': return enumValue(value,['none','rgb','bgr','vrgb','vbgr']);
			case '/Xfce/SyncThemes': case '/Gtk/ButtonImages': case '/Gtk/MenuImages':
			case '/Gtk/CanChangeAccels': case '/Gtk/DialogsUseHeader':
			case '/Net/EnableEventSounds': case '/Net/EnableInputFeedbackSounds':
			case '/Vibeos/RenderAtScreenResolution': return typeof value === 'boolean';
			case '/Gdk/WindowScalingFactor': return value === 1 || value === 2;
			case '/Gtk/CursorThemeName': return enumValue(value, acceptedCursorThemeNames);
			case '/Gtk/CursorThemeSize': return finiteRange(value,16,64,true);
			case '/Mouse/Speed': return finiteRange(value,0.5,2);
			case '/Net/DndDragThreshold': return finiteRange(value,1,100,true);
			case '/Net/DoubleClickTime': return finiteRange(value,100,2000,true);
			case '/Net/DoubleClickDistance': return finiteRange(value,1,100,true);
		}
	}
	if(channel === 'pointers'){
		switch(path){
			case '/Virtual_core_pointer/Enabled':
			case '/Virtual_core_pointer/RightHanded':
			case '/Virtual_core_pointer/ReverseScrolling':
			case '/Touchpad/Enabled':
			case '/Touchpad/RightHanded':
			case '/Touchpad/ReverseScrolling':
				return typeof value === 'boolean';
			case '/Virtual_core_pointer/Acceleration':
			case '/Touchpad/Acceleration':
				return finiteRange(value,0,10);
			case '/Virtual_core_pointer/Threshold':
			case '/Touchpad/Threshold':
				return finiteRange(value,1,30,true);
		}
	}
	if(channel === 'xfwm4')return validateXfwm(path,value) ?? false;
	if(channel === 'xfce4-panel'){
		switch(path){
			case '/panels': return uniqueIds(value,32) && (value as number[]).length > 0;
			case '/plugins/plugin-1/button-icon': return validApplicationsMenuIcon(value);
			case '/plugins/plugin-1/button-title': return typeof value === 'string' && value.length >= 1 && value.length <= 64 &&
				!/[\u0000-\u001f\u007f<>]/.test(value) && value.trim() === value;
			case '/plugins/plugin-1/show-button-title':
			case '/plugins/plugin-1/show-generic-names':
			case '/plugins/plugin-1/show-menu-icons':
			case '/plugins/plugin-1/show-tooltips': return typeof value === 'boolean';
			case '/plugins/plugin-1/custom-menu': return value === false;
			case '/plugins/plugin-1/custom-menu-file': return value === '';
		}
		return dynamicSpec(channel,path,lookup)?.valid(value) ?? false;
	}
	if(channel === 'xfdesktop'){
		switch(path){
			case '/backdrop/screen0/monitor0/workspace0/last-image':
				return typeof value === 'string' && value.length <= 240 &&
					(/^\/tango\/wallpapers\/[\w-]+\.png$/.test(value) ||
					/^wallpapers\/[\w-]+\.png$/.test(value) ||
					/^\/wallpapers\/[^"\\<>]+$/.test(value) ||
					/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(value));
			case '/backdrop/screen0/monitor0/workspace0/color': return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
			case '/backdrop/single-workspace-mode': case '/desktop-icons/show-home': return typeof value === 'boolean';
			case '/desktop-icons/style': return enumValue(value,['none','normal','minimal']);
			case '/desktop-icons/icon-size': return finiteRange(value,16,128,true);
		}
	}
	return false;
};

const defaultCopy = (): XfconfSchema => ({
	xsettings: {...xfconfDefaults.xsettings},
	pointers: {...xfconfDefaults.pointers},
	xfwm4: {...xfconfDefaults.xfwm4},
	'xfce4-panel': {...xfconfDefaults['xfce4-panel']},
	xfdesktop: {...xfconfDefaults.xfdesktop},
	'xfce4-keyboard-shortcuts': {...xfconfDefaults['xfce4-keyboard-shortcuts']},
});
const copyValues = (state: XfconfSchema): XfconfSchema => ({
	xsettings: {...state.xsettings},
	pointers: {...state.pointers},
	xfwm4: {...state.xfwm4},
	'xfce4-panel': {...state['xfce4-panel']},
	xfdesktop: {...state.xfdesktop},
	'xfce4-keyboard-shortcuts': {...state['xfce4-keyboard-shortcuts']},
});
// The single-panel vibeOS keys (string position, autohide and background
// style, locked and rows) map onto upstream's numeric PanelWindow values.
const legacyPanelBase = '/panels/panel-0/';
export const isLegacyPanelDocument = (source: unknown): boolean => isObject(source) &&
	(['locked','rows','autohide'].some(key => own(source,legacyPanelBase + key)) ||
	['position','autohide-behavior','background-style'].some(key => typeof source[legacyPanelBase + key] === 'string' &&
		!String(source[legacyPanelBase + key]).startsWith('p=')));
const migratePanelValues = (source: Record<string, unknown>): Record<string, unknown> => {
	if(!isLegacyPanelDocument(source))return source;
	const result: Record<string, unknown> = {...source};
	const read = (key: string): unknown => source[legacyPanelBase + key];
	const write = (key: string, value: unknown): void => {result[legacyPanelBase + key] = value;};
	const length = read('length');
	const position = read('position');
	if(position === 'bottom')write('position','p=10;x=0;y=0');
	else if(position === 'left' || position === 'right'){
		write('position',position === 'left' ? 'p=7;x=0;y=0' : 'p=3;x=0;y=0');
		write('mode',1);
	}else if(typeof length === 'number' && length < 100)write('position','p=9;x=0;y=0');
	else delete result[legacyPanelBase + 'position'];
	const autohide = read('autohide-behavior') ?? read('autohide');
	if(typeof autohide === 'string')write('autohide-behavior',['never','intelligently','always'].indexOf(autohide));
	const color = read('background-rgba');
	const style = read('background-style');
	if(style === 'transparent'){
		write('background-style',1);
		write('background-rgba',(typeof color === 'string' ? color.slice(0,7) : '#1c1c1c') + '00');
	}else if(typeof style === 'string')write('background-style',typeof color === 'string' ? 1 : 0);
	else if(typeof color === 'string')write('background-style',1);
	if(typeof read('locked') === 'boolean')write('position-locked',read('locked'));
	if(typeof read('rows') === 'number')write('nrows',read('rows'));
	for(const key of ['locked','rows','autohide'])delete result[legacyPanelBase + key];
	return result;
};
// Panel and plugin trees are dynamic. Plugin types load first because each
// plugin property is validated against its plugin's GObject class.
const applyDynamicPanelValues = (result: XfconfSchema, source: Record<string, unknown>): void => {
	const target = result['xfce4-panel'] as unknown as Record<string, unknown>;
	const lookup = (path: string): unknown => own(target,path) ? target[path] : dynamicSpec('xfce4-panel',path)?.fallback;
	const paths = Object.keys(source).filter(path => !own(xfconfDefaults['xfce4-panel'],path)).slice(0,4000);
	for(const pass of [0,1])for(const path of paths){
		if((pass === 0) === panelPluginPropertyPath.test(path))continue;
		if(validate('xfce4-panel',path,source[path],lookup))target[path] = freezeAtom(source[path]);
	}
};
// Layouts saved by vibeOS before it followed upstream's default.xml (one
// panel-0 with the Docklike taskbar, whose pinned launchers duplicated the
// window buttons) start over from the upstream default; the Applications Menu
// plugin's own settings are kept.
let panelLayoutReset = false;
// set once the stored layout has been checked, so a Docklike plugin the user
// adds afterwards stays
export const panelLayoutMigrationKey = 'vibeos.xfconf.panel-layout.v2';
const panelLayoutMigrated = (): boolean => {
	try{
		return typeof localStorage !== 'undefined' && localStorage.getItem(panelLayoutMigrationKey) === '1';
	}catch{return false;}
};
const resetOldPanelLayout = (result: XfconfSchema, source: Record<string, unknown>): void => {
	if(panelLayoutMigrated())return;
	const panelValues = result['xfce4-panel'] as unknown as Record<string, XfconfAtom>;
	const value = (path: string): XfconfAtom | undefined => own(panelValues,path) ? panelValues[path] : undefined;
	const panels = (value('/panels') ?? []) as readonly number[];
	const impliedPanel0 = panels.includes(0) && !own(source,'/panels/panel-0/plugin-ids');
	if(!impliedPanel0)return;
	const kept: Record<string, XfconfAtom> = {};
	for(const path of Object.keys(panelValues))
		if(path.startsWith('/plugins/plugin-1/') && own(xfconfDefaults['xfce4-panel'],path))kept[path] = panelValues[path];
	result['xfce4-panel'] = {...xfconfDefaults['xfce4-panel'],...kept} as XfconfSchema['xfce4-panel'];
	panelLayoutReset = true;
};
const applyStored = (raw: unknown): XfconfSchema => {
	panelLayoutReset = false;
	const result = defaultCopy();
	if(!isObject(raw))return result;
	const legacy = raw.version === 0 || raw.version === undefined;
	if(!legacy && raw.version !== xfconfVersion)return result;
	const values = isObject(raw.values) ? raw.values : legacy && isObject(raw.channels) ? raw.channels : legacy ? raw : null;
	if(!values)return result;
	for(const channel of channels){
		const source = values[channel];
		if(!isObject(source))continue;
		const migrated = channel === 'xfce4-panel' ? migratePanelValues(source) : source;
		for(const path of Object.keys(xfconfDefaults[channel])){
			const candidate = migrated[path];
			if(!validate(channel,path,candidate))continue;
			// Cross-channel typings are checked in validate; indexing here is runtime schema traversal.
			(result[channel] as unknown as Record<string, unknown>)[path] = freezeAtom(candidate);
		}
		if(channel === 'xfce4-panel'){
			applyDynamicPanelValues(result,migrated);
			resetOldPanelLayout(result,migrated);
		}
	}
	const bindings = result['xfce4-keyboard-shortcuts'] as Record<string,string | boolean>;
	const seen = new Set<string>();
	for(const path of Object.keys(bindings)){
		const binding = bindings[path];
		if(typeof binding !== 'string' || !binding)continue;
		if(seen.has(binding))bindings[path] = xfconfDefaults['xfce4-keyboard-shortcuts'][path as ShortcutAction];
		if(seen.has(bindings[path] as string))bindings[path] = '';
		if(bindings[path])seen.add(bindings[path] as string);
	}
	return result;
};

export class XfconfStore {
	private state: XfconfSchema;
	private readonly listeners = new Set<{listener: XfconfListener; filter: XfconfSubscription}>();
	private readonly onStorage = (event: StorageEvent): void => {
		if(event.key !== xfconfStorageKey && event.key !== null)return;
		this.refresh(event.key === null ? this.readStorage() : event.newValue);
	};

	constructor(){
		let loaded: unknown = null;
		try{loaded = JSON.parse(this.readStorage() ?? 'null');}catch { /* ignore corrupted storage */ }
		this.state = applyStored(loaded);
		const storedPanel = isObject(loaded) && isObject(loaded.values) ? loaded.values['xfce4-panel'] : undefined;
		if(isObject(loaded) && (panelLayoutReset || loaded.version === 0 || loaded.version === undefined || isLegacyPanelDocument(storedPanel))){
			// Legacy values are copied into the versioned key on the first successful load.
			this.persist();
		}
		try{
			if(typeof localStorage !== 'undefined')localStorage.setItem(panelLayoutMigrationKey,'1');
		}catch { /* without storage every load starts from the defaults anyway */ }
		if(typeof window !== 'undefined' && typeof window.addEventListener === 'function')window.addEventListener('storage',this.onStorage);
	}
	private readStorage(): string | null {
		try{
			return typeof localStorage === 'undefined' ? null :
				localStorage.getItem(xfconfStorageKey) ?? localStorage.getItem(xfconfLegacyStorageKey);
		}catch{return null;}
	}
	private persist(): void {
		const values: FlatValues = {};
		for(const channel of channels){
			const overrides: Record<string, unknown> = Object.create(null);
			for(const path of Object.keys(this.state[channel])){
				const value = (this.state[channel] as unknown as Record<string, unknown>)[path];
				if(!sameAtom(value,this.fallback(this.state,channel,path)))overrides[path] = value;
			}
			if(Object.keys(overrides).length)values[channel] = overrides;
		}
		const document: SavedDocument = {version:xfconfVersion,values};
		try{
			localStorage.setItem(xfconfStorageKey,JSON.stringify(document));
			localStorage.removeItem(xfconfLegacyStorageKey);
		}catch { /* memory state continues if browser storage is unavailable */ }
	}
	private emit(before: XfconfSchema, source: XfconfSource): void {
		for(const channel of channels){
			const paths = new Set([...Object.keys(before[channel]),...Object.keys(this.state[channel])]);
			for(const path of paths){
				const previous = this.valueIn(before,channel,path) ?? '';
				const value = this.valueIn(this.state,channel,path) ?? '';
				if(sameAtom(previous,value))continue;
				const change: XfconfChange = {channel,path,value,previous,source};
				for(const subscription of [...this.listeners]){
					if(subscription.filter.channel && subscription.filter.channel !== channel)continue;
					if(subscription.filter.path && subscription.filter.path !== path)continue;
					subscription.listener(change);
				}
			}
		}
	}
	private refresh(raw: string | null): void {
		let parsed: unknown = null;
		try{parsed = raw === null ? null : JSON.parse(raw);}catch{return;}
		const before = this.state;
		this.state = applyStored(parsed);
		this.emit(before,'storage');
	}
	// Static keys always hold a value; dynamic xfce4-panel keys fall back to
	// their panel window or plugin class default while unset.
	private fallback(state: XfconfSchema, channel: XfconfChannel, path: string): XfconfAtom | undefined {
		const defaults = xfconfDefaults[channel] as unknown as Record<string, XfconfAtom>;
		if(own(defaults,path))return defaults[path];
		return dynamicSpec(channel,path,key => this.valueIn(state,channel,key))?.fallback;
	}
	private valueIn(state: XfconfSchema, channel: XfconfChannel, path: string): XfconfAtom | undefined {
		const values = state[channel] as unknown as Record<string, XfconfAtom>;
		return own(values,path) ? values[path] : this.fallback(state,channel,path);
	}
	getProperty<C extends XfconfChannel, P extends XfconfPath<C>>(channel: C, path: P): XfconfValue<C,P> {
		if(!isChannel(channel) || !isProperty(channel,path))throw new RangeError('Unknown Xfconf property');
		const value = this.valueIn(this.state,channel,path);
		if(value === undefined)throw new RangeError('Unknown Xfconf property');
		return value as XfconfValue<C,P>;
	}
	getChannel<C extends XfconfChannel>(channel: C): Readonly<XfconfSchema[C]> {
		if(!isChannel(channel))throw new RangeError('Unknown Xfconf channel');
		return {...this.state[channel]};
	}
	getSnapshot(): XfconfSchema {
		return copyValues(this.state);
	}
	setProperty<C extends XfconfChannel, P extends XfconfPath<C>>(channel: C, path: P, value: XfconfValue<C,P>): void {
		if(!isChannel(channel) || !isProperty(channel,path))throw new RangeError('Unknown Xfconf property');
		const normalized = channel === 'xfce4-keyboard-shortcuts' && typeof value === 'string' ? normalizeShortcut(value) : value;
		if(!validate(channel,path,normalized,key => this.valueIn(this.state,channel,key)))
			throw new TypeError('Invalid Xfconf property value: ' + channel + path);
		if(channel === 'xfce4-keyboard-shortcuts' && typeof normalized === 'string' && normalized){
			const conflict = this.findShortcutConflict(normalized as string, path);
			if(conflict)throw new Error('Shortcut already assigned to ' + conflict);
		}
		if(own(this.state[channel],path) && sameAtom(this.state[channel][path],normalized))return;
		const before = copyValues(this.state);
		(this.state[channel] as Record<P, XfconfValue<C,P>>)[path] = freezeAtom(normalized) as XfconfValue<C,P>;
		this.persist();
		this.emit(before,'local');
	}
	// One validated write, persist and notification for several xfce4-panel
	// properties, like adding or removing a whole panel or plugin. Each base in
	// resetBases is removed recursively first (xfconf_channel_reset_property).
	updatePanelTree(values: Readonly<Record<string, XfconfAtom>>, resetBases: readonly string[] = []): void {
		const draft = copyValues(this.state);
		const target = draft['xfce4-panel'] as unknown as Record<string, XfconfAtom>;
		const defaults = xfconfDefaults['xfce4-panel'] as unknown as Record<string, XfconfAtom>;
		for(const base of resetBases){
			if(!/^\/(?:panels\/panel-\d{1,4}|plugins\/plugin-\d{1,4})$/.test(base))throw new RangeError('Invalid panel property base');
			for(const path of Object.keys(target)){
				if(path !== base && !path.startsWith(base + '/'))continue;
				if(own(defaults,path))target[path] = defaults[path];
				else delete target[path];
			}
		}
		const ordered = Object.keys(values).sort((a,b) => Number(panelPluginPropertyPath.test(a)) - Number(panelPluginPropertyPath.test(b)));
		for(const path of ordered){
			if(!isProperty('xfce4-panel',path) ||
				!validate('xfce4-panel',path,values[path],key => this.valueIn(draft,'xfce4-panel',key)))
				throw new TypeError('Invalid Xfconf property value: xfce4-panel' + path);
			target[path] = freezeAtom(values[path]);
		}
		const before = this.state;
		this.state = draft;
		this.persist();
		this.emit(before,'local');
	}
	resetProperty<C extends XfconfChannel, P extends XfconfPath<C>>(channel: C, path: P): void {
		if(!isChannel(channel) || !isProperty(channel,path))throw new RangeError('Unknown Xfconf property');
		if(!own(xfconfDefaults[channel],path)){
			if(!own(this.state[channel],path))return;
			const before = copyValues(this.state);
			delete (this.state[channel] as Record<string, unknown>)[path];
			this.persist();
			this.emit(before,'reset');
			return;
		}
		const value = xfconfDefaults[channel][path];
		if(sameAtom(this.state[channel][path],value))return;
		if(channel === 'xfce4-keyboard-shortcuts' && typeof value === 'string' && value){
			const conflict = this.findShortcutConflict(value,path);
			if(conflict)throw new Error('Shortcut already assigned to ' + conflict);
		}
		const before = copyValues(this.state);
		(this.state[channel] as Record<P, XfconfValue<C,P>>)[path] = value;
		this.persist();
		this.emit(before,'reset');
	}
	resetChannel<C extends XfconfChannel>(channel: C): void {
		if(!isChannel(channel))throw new RangeError('Unknown Xfconf channel');
		const before = copyValues(this.state);
		(this.state as unknown as Record<string,unknown>)[channel] = {...xfconfDefaults[channel]};
		this.persist();
		this.emit(before,'reset');
	}
	resetAll(): void {
		const before = this.state;
		this.state = defaultCopy();
		this.persist();
		this.emit(before,'reset');
	}
	subscribe(listener: XfconfListener, filter: XfconfSubscription = {}): () => void {
		if(typeof listener !== 'function')throw new TypeError('Listener must be a function');
		if(filter.channel && !isChannel(filter.channel))throw new RangeError('Unknown Xfconf channel');
		if(filter.path && (!filter.channel || !isProperty(filter.channel,filter.path)))
			throw new RangeError('Path filter requires a known channel and property');
		const subscription = {listener,filter:{...filter}};
		this.listeners.add(subscription);
		return () => {this.listeners.delete(subscription);};
	}
	findShortcutConflict(shortcut: string, excluding?: ShortcutAction | string): ShortcutAction | null {
		const normalized = normalizeShortcut(shortcut);
		if(!normalized)return null;
		const values = this.state['xfce4-keyboard-shortcuts'];
		for(const path of Object.keys(values) as ShortcutAction[])
			if(path !== excluding && values[path] === normalized)return path;
		return null;
	}
	setShortcut(action: string, shortcut: string): void {
		if(action === '/general/enabled' || !isProperty('xfce4-keyboard-shortcuts',action))
			throw new RangeError('Unknown shortcut action');
		this.setProperty('xfce4-keyboard-shortcuts',action,shortcut);
	}
	dispose(): void {
		if(typeof window !== 'undefined')window.removeEventListener('storage',this.onStorage);
		this.listeners.clear();
	}
}

export const xfconf = new XfconfStore();
