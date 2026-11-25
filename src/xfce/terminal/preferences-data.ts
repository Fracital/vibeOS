// Generated from xfce4-terminal c99590fe terminal-preferences.c/h.
// SPDX-License-Identifier: GPL-2.0-or-later
export const preferenceSchema = {
  "background-mode": [
    "enum",
    "BackgroundMode",
    0,
    [
      "TERMINAL_BACKGROUND_SOLID",
      "TERMINAL_BACKGROUND_IMAGE",
      "TERMINAL_BACKGROUND_TRANSPARENT"
    ]
  ],
  "background-image-file": [
    "string",
    "BackgroundImageFile",
    null
  ],
  "background-image-style": [
    "enum",
    "BackgroundImageStyle",
    0,
    [
      "TERMINAL_BACKGROUND_STYLE_TILED",
      "TERMINAL_BACKGROUND_STYLE_CENTERED",
      "TERMINAL_BACKGROUND_STYLE_SCALED",
      "TERMINAL_BACKGROUND_STYLE_STRETCHED",
      "TERMINAL_BACKGROUND_STYLE_FILLED"
    ]
  ],
  "background-darkness": [
    "double",
    "BackgroundDarkness",
    0.5,
    0.0,
    1.0
  ],
  "background-image-shading": [
    "double",
    "BackgroundImageShading",
    0.5,
    0.0,
    1.0
  ],
  "binding-backspace": [
    "enum",
    "BindingBackspace",
    0,
    [
      "TERMINAL_ERASE_BINDING_AUTO",
      "TERMINAL_ERASE_BINDING_ASCII_DELETE",
      "TERMINAL_ERASE_BINDING_DELETE_SEQUENCE",
      "TERMINAL_ERASE_BINDING_ASCII_BACKSPACE",
      "TERMINAL_ERASE_BINDING_ERASE_TTY"
    ]
  ],
  "binding-delete": [
    "enum",
    "BindingDelete",
    0,
    [
      "TERMINAL_ERASE_BINDING_AUTO",
      "TERMINAL_ERASE_BINDING_ASCII_DELETE",
      "TERMINAL_ERASE_BINDING_DELETE_SEQUENCE",
      "TERMINAL_ERASE_BINDING_ASCII_BACKSPACE",
      "TERMINAL_ERASE_BINDING_ERASE_TTY"
    ]
  ],
  "binding-shift-enter": [
    "enum",
    "BindingShiftEnter",
    0,
    [
      "TERMINAL_SHIFT_ENTER_BINDING_DEFAULT",
      "TERMINAL_SHIFT_ENTER_BINDING_CSI_U",
      "TERMINAL_SHIFT_ENTER_BINDING_LF"
    ]
  ],
  "binding-ambiguous-width": [
    "enum",
    "BindingAmbiguousWidth",
    0,
    [
      "TERMINAL_AMBIGUOUS_WIDTH_BINDING_NARROW",
      "TERMINAL_AMBIGUOUS_WIDTH_BINDING_WIDE"
    ]
  ],
  "color-foreground": [
    "string",
    "ColorForeground",
    "#ffffff"
  ],
  "color-background": [
    "string",
    "ColorBackground",
    "#000000"
  ],
  "color-background-vary": [
    "boolean",
    "ColorBackgroundVary",
    false
  ],
  "color-cursor-foreground": [
    "string",
    "ColorCursorForeground",
    ""
  ],
  "color-cursor": [
    "string",
    "ColorCursor",
    ""
  ],
  "color-cursor-use-default": [
    "boolean",
    "ColorCursorUseDefault",
    true
  ],
  "color-selection": [
    "string",
    "ColorSelection",
    ""
  ],
  "color-selection-background": [
    "string",
    "ColorSelectionBackground",
    ""
  ],
  "color-selection-use-default": [
    "boolean",
    "ColorSelectionUseDefault",
    true
  ],
  "color-bold": [
    "string",
    "ColorBold",
    ""
  ],
  "color-bold-use-default": [
    "boolean",
    "ColorBoldUseDefault",
    true
  ],
  "color-palette": [
    "string",
    "ColorPalette",
    "#000000;#aa0000;#00aa00;#aa5500;#0000aa;#aa00aa;#00aaaa;#aaaaaa;#555555;#ff5555;#55ff55;#ffff55;#5555ff;#ff55ff;#55ffff;#ffffff"
  ],
  "color-bold-is-bright": [
    "boolean",
    "ColorBoldIsBright",
    true
  ],
  "color-use-theme": [
    "boolean",
    "ColorUseTheme",
    false
  ],
  "tab-activity-color": [
    "string",
    "TabActivityColor",
    "#aa0000"
  ],
  "tab-activity-timeout": [
    "uint",
    "TabActivityTimeout",
    2,
    0,
    30
  ],
  "command-login-shell": [
    "boolean",
    "CommandLoginShell",
    false
  ],
  "command-update-records": [
    "boolean",
    "CommandUpdateRecords",
    false
  ],
  "run-custom-command": [
    "boolean",
    "RunCustomCommand",
    false
  ],
  "custom-command": [
    "string",
    "CustomCommand",
    ""
  ],
  "use-default-working-dir": [
    "boolean",
    "UseDefaultWorkingDir",
    false
  ],
  "default-working-dir": [
    "string",
    "DefaultWorkingDir",
    ""
  ],
  "dropdown-animation-time": [
    "uint",
    "DropdownAnimationTime",
    0,
    0,
    500
  ],
  "dropdown-keep-open-default": [
    "boolean",
    "DropdownKeepOpenDefault",
    false
  ],
  "dropdown-keep-above": [
    "boolean",
    "DropdownKeepAbove",
    true
  ],
  "dropdown-toggle-focus": [
    "boolean",
    "DropdownToggleFocus",
    false
  ],
  "dropdown-status-icon": [
    "boolean",
    "DropdownStatusIcon",
    true
  ],
  "dropdown-width": [
    "uint",
    "DropdownWidth",
    80,
    10,
    100
  ],
  "dropdown-height": [
    "uint",
    "DropdownHeight",
    50,
    10,
    100
  ],
  "dropdown-opacity": [
    "uint",
    "DropdownOpacity",
    100,
    0,
    100
  ],
  "dropdown-position": [
    "uint",
    "DropdownPosition",
    50,
    0,
    100
  ],
  "dropdown-position-vertical": [
    "uint",
    "DropdownPositionVertical",
    0,
    0,
    100
  ],
  "dropdown-move-to-active": [
    "boolean",
    "DropdownMoveToActive",
    true
  ],
  "dropdown-always-show-tabs": [
    "boolean",
    "DropdownAlwaysShowTabs",
    true
  ],
  "dropdown-show-borders": [
    "boolean",
    "DropdownShowBorders",
    false
  ],
  "dropdown-parameters-once": [
    "boolean",
    "DropdownParametersOnce",
    false
  ],
  "encoding": [
    "string",
    "Encoding",
    null
  ],
  "font-allow-bold": [
    "boolean",
    "FontAllowBold",
    true
  ],
  "font-name": [
    "string",
    "FontName",
    "Monospace 12"
  ],
  "font-use-system": [
    "boolean",
    "FontUseSystem",
    false
  ],
  "misc-always-show-tabs": [
    "boolean",
    "MiscAlwaysShowTabs",
    false
  ],
  "misc-bell": [
    "boolean",
    "MiscBell",
    false
  ],
  "misc-bell-urgent": [
    "boolean",
    "MiscBellUrgent",
    false
  ],
  "misc-borders-default": [
    "boolean",
    "MiscBordersDefault",
    true
  ],
  "misc-maximize-default": [
    "boolean",
    "MiscMaximizeDefault",
    false
  ],
  "misc-cursor-blinks": [
    "boolean",
    "MiscCursorBlinks",
    false
  ],
  "misc-cursor-shape": [
    "enum",
    "MiscCursorShape",
    0,
    [
      "TERMINAL_CURSOR_SHAPE_BLOCK",
      "TERMINAL_CURSOR_SHAPE_IBEAM",
      "TERMINAL_CURSOR_SHAPE_UNDERLINE"
    ]
  ],
  "misc-default-geometry": [
    "string",
    "MiscDefaultGeometry",
    "80x24"
  ],
  "misc-inherit-geometry": [
    "boolean",
    "MiscInheritGeometry",
    false
  ],
  "misc-menubar-default": [
    "boolean",
    "MiscMenubarDefault",
    true
  ],
  "misc-mouse-autohide": [
    "boolean",
    "MiscMouseAutohide",
    false
  ],
  "misc-mouse-wheel-zoom": [
    "boolean",
    "MiscMouseWheelZoom",
    true
  ],
  "misc-resize-on-zoom": [
    "boolean",
    "MiscResizeOnZoom",
    true
  ],
  "misc-toolbar-default": [
    "boolean",
    "MiscToolbarDefault",
    false
  ],
  "misc-confirm-close": [
    "boolean",
    "MiscConfirmClose",
    true
  ],
  "misc-cycle-tabs": [
    "boolean",
    "MiscCycleTabs",
    true
  ],
  "misc-tab-close-buttons": [
    "boolean",
    "MiscTabCloseButtons",
    true
  ],
  "misc-tab-close-middle-click": [
    "boolean",
    "MiscTabCloseMiddleClick",
    true
  ],
  "misc-tab-position": [
    "enum",
    "MiscTabPosition",
    2,
    [
      "GTK_POS_LEFT",
      "GTK_POS_RIGHT",
      "GTK_POS_TOP",
      "GTK_POS_BOTTOM"
    ]
  ],
  "misc-highlight-urls": [
    "boolean",
    "MiscHighlightUrls",
    true
  ],
  "misc-middle-click-opens-uri": [
    "boolean",
    "MiscMiddleClickOpensUri",
    false
  ],
  "misc-copy-on-select": [
    "boolean",
    "MiscCopyOnSelect",
    false
  ],
  "misc-rewrap-on-resize": [
    "boolean",
    "MiscRewrapOnResize",
    true
  ],
  "misc-slim-tabs": [
    "boolean",
    "MiscSlimTabs",
    false
  ],
  "misc-new-tab-adjacent": [
    "boolean",
    "MiscNewTabAdjacent",
    false
  ],
  "misc-show-relaunch-dialog": [
    "boolean",
    "MiscShowRelaunchDialog",
    true
  ],
  "misc-search-dialog-opacity": [
    "uint",
    "MiscSearchDialogOpacity",
    100,
    0,
    100
  ],
  "misc-show-unsafe-paste-dialog": [
    "boolean",
    "MiscShowUnsafePasteDialog",
    true
  ],
  "misc-right-click-action": [
    "enum",
    "MiscRightClickAction",
    0,
    [
      "TERMINAL_RIGHT_CLICK_ACTION_CONTEXT_MENU",
      "TERMINAL_RIGHT_CLICK_ACTION_PASTE_CLIPBOARD",
      "TERMINAL_RIGHT_CLICK_ACTION_PASTE_SELECTION"
    ]
  ],
  "misc-hyperlinks-enabled": [
    "boolean",
    "MiscHyperlinksEnabled",
    true
  ],
  "scrolling-bar": [
    "enum",
    "ScrollingBar",
    2,
    [
      "TERMINAL_SCROLLBAR_NONE",
      "TERMINAL_SCROLLBAR_LEFT",
      "TERMINAL_SCROLLBAR_RIGHT"
    ]
  ],
  "overlay-scrolling": [
    "boolean",
    "OverlayScrolling",
    false
  ],
  "scrolling-lines": [
    "uint",
    "ScrollingLines",
    1000,
    0,
    1048576
  ],
  "scrolling-unlimited": [
    "boolean",
    "ScrollingUnlimited",
    false
  ],
  "kinetic-scrolling": [
    "boolean",
    "KineticScrolling",
    false
  ],
  "scrolling-on-output": [
    "boolean",
    "ScrollingOnOutput",
    false
  ],
  "scrolling-on-keystroke": [
    "boolean",
    "ScrollingOnKeystroke",
    true
  ],
  "shortcuts-no-menukey": [
    "boolean",
    "ShortcutsNoMenukey",
    false
  ],
  "shortcuts-no-mnemonics": [
    "boolean",
    "ShortcutsNoMnemonics",
    false
  ],
  "title-initial": [
    "string",
    "TitleInitial",
    "Terminal"
  ],
  "title-mode": [
    "enum",
    "TitleMode",
    2,
    [
      "TERMINAL_TITLE_REPLACE",
      "TERMINAL_TITLE_PREPEND",
      "TERMINAL_TITLE_APPEND",
      "TERMINAL_TITLE_HIDE",
      "TERMINAL_TITLE_DEFAULT"
    ]
  ],
  "word-chars": [
    "string",
    "WordChars",
    "-A-Za-z0-9,./?%&#:_=+@~"
  ],
  "text-blink-mode": [
    "enum",
    "TextBlinkMode",
    3,
    [
      "TERMINAL_TEXT_BLINK_MODE_NEVER",
      "TERMINAL_TEXT_BLINK_MODE_FOCUSED",
      "TERMINAL_TEXT_BLINK_MODE_UNFOCUSED",
      "TERMINAL_TEXT_BLINK_MODE_ALWAYS"
    ]
  ],
  "cell-width-scale": [
    "double",
    "CellWidthScale",
    1.0,
    1.0,
    2.0
  ],
  "cell-height-scale": [
    "double",
    "CellHeightScale",
    1.0,
    1.0,
    2.0
  ],
  "enable-sixel": [
    "boolean",
    "EnableSixel",
    true
  ]
} as const;
