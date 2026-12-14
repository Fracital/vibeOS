# StartAllBackCfg.exe IDA Pro analysis: registry keys and shell presets

Source binary: `/tmp/startallback-unpacked/StartAllBackCfg.exe` (64-bit Delphi VCL executable, imagebase `0x400000`, analyzed via `ida-pro-mcp` Hex-Rays decompiler and binary tables/DFM resources).

## Registry helpers and IPC notifications

- `sub_5ADDB0(key, valueName, defaultDword)` -> reads `REG_DWORD` from `HKCU\<key>\<valueName>`, returning `defaultDword` on failure (wraps `sub_5ADCB0` with `HKEY_CURRENT_USER = 0x80000001`).
- `sub_5ADE40(key, valueName, dwordVal)` -> writes `REG_DWORD` to `HKCU\<key>\<valueName>`.
- `sub_5ADBD0(&outStr, key, valueName)` -> reads `REG_SZ` from `HKCU\<key>\<valueName>`.
- `sub_5ADEF0(key, valueName, strVal)` -> writes `REG_SZ` to `HKCU\<key>\<valueName>`.
- `sub_5AD240()` -> returns `Shell_TrayWnd` `HWND`. Setting changes notify the live shell via `SendMessageW(Shell_TrayWnd, WM_SETTINGCHANGE (0x1A), 0, lParam)` with `lParam` tokens `"SIBSettings"`, `"SIBTaskbar"`, `"SIBTaskbarColor"`, `"SIBOrb"`, `"TraySettings"`, `"PurgeAllMetroIcons"`, or `PostMessageW(DV2ControlHost, WM_DWMCOMPOSITIONCHANGED (0x31E), 0, 0)`.

---

## 1. Shell presets (`TfrmWelcome`, `sub_5B4B80` and `sub_5B5100`)

Clicking one of the three preset buttons in `TfrmWelcome` calls `sub_5B4B80(this, sender)`. Each preset writes seven registry values (six under `HKCU\SOFTWARE\StartIsBack` and one under `HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\Advanced`), resets a zero-height `PreviewPaneSizer` via `sub_5ADA50`, and broadcasts `WM_SETTINGCHANGE` (`"SIBSettings"`, `"SIBTaskbar"`, `"TraySettings"`).

| Registry key and value | Type | `Proper 11` (`btnWin11`) | `Kinda 10` (`btnWin10`, `a1+1168`) | `Remastered 7` (`btnWin7`, `a1+1176`) |
| --- | --- | --- | --- | --- |
| `HKCU\SOFTWARE\StartIsBack\AlterStyle` | `REG_SZ` | `""` (Default, rounded Win11) | `"Plain8.msstyles"` | `"Windows 7.msstyles"` |
| `HKCU\SOFTWARE\StartIsBack\TaskbarStyle` | `REG_SZ` | `""` (Default, rounded Win11) | `"Plain8.msstyles"` | `"Windows 7.msstyles"` |
| `HKCU\SOFTWARE\StartIsBack\OrbBitmap` | `REG_SZ` | `<OrbsDir>` (empty filename -> default orb) | `<OrbsDir>w8logo.svg` | `<OrbsDir>Windows 7.orb` |
| `HKCU\SOFTWARE\StartIsBack\FrameStyle` | `REG_DWORD` | `0` (Win11 Command Bar) | `1` (Win10 Ribbon UI) | `2` (Win7 Command Bar) |
| `HKCU\SOFTWARE\StartIsBack\SysTrayStyle` | `REG_DWORD` | `0` (Windows 11 flyouts) | `1` (Windows 10 flyouts) | `2` (Windows 7 flyouts) |
| `HKCU\SOFTWARE\StartIsBack\BottomDetails` | `REG_DWORD` | `0` (off) | `0` (off) | `1` (details pane on bottom) |
| `HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\Advanced\ShowStatusBar` | `REG_DWORD` | `1` (on) | `1` (on) | `0` (off) |

Preset descriptions (`sub_5B5100`):
- **Proper 11**: Round Start menu and taskbar elements; corner taskbar icons open Win11 flyouts if possible; New Command Bar in Windows Explorer.
- **Kinda 10**: Square Start Menu and taskbar elements; corner taskbar icons open Win10 flyouts if possible; Ribbon UI in Windows Explorer.
- **Remastered 7**: Aero Start Menu and taskbar style; corner taskbar icons open Win7 flyouts if possible; Simple UI and details on bottom in Windows Explorer.

`sub_5ADA50` checks `HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\Modules\GlobalSettings\Sizer\PreviewPaneSizer` (16-byte `REG_BINARY`) and deletes it if `*(int*)(buf + 4) == 0`.

---

## 2. Start Menu settings (`TfrmStartMenu`, `sub_5C1540`, `sub_5BCED0`, `sub_5BD7B0`)

### Core Start Menu values (`HKCU\SOFTWARE\StartIsBack`)

| Value name | Type | Default | Values and behavior | Function(s) |
| --- | --- | --- | --- | --- |
| `WinkeyFunction` | `REG_DWORD` | `0` | `0` = Use enhanced classic start menu (checked), `1` = disabled (unchecked) | `sub_5C1540`, `sub_5C0D00` |
| `AlterStyle` | `REG_SZ` | `""` | Start menu visual style filename from `<InstallDir>\Styles\*.msstyles`: `""` = `Default` (Proper 11), `"Plain8.msstyles"`, `"Windows 7.msstyles"`, or custom `.msstyles` | `sub_5C1230`, `sub_5C0FA0` |
| `Start_LargeMFUIcons` | `REG_DWORD` | `1` | `cmbIconSize` index: `0` = `S`, `1` = `L` (default), `2` = `M` | `sub_5C1540`, `sub_5C0DC0`, `sub_5C0C90` |
| `Start_MinMFU` | `REG_DWORD` | `10` | Minimum MFU icon count (`udMFU` range `0..60`, reset to `10` by `sub_5C0C90`) | `sub_5C1540`, `sub_5C1180`, `sub_5C0C90` |
| `Start_LargeFlyoutIcons` | `REG_DWORD` | `0` | Custom folders dialog (`TCustomFolders`): `0` = small flyout icons, `1` = large flyout icons | `sub_5BE980`, `sub_5BE440` |

Related Explorer keys edited from `TfrmStartMenu` / `TCustomFolders`:
- `HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\Advanced\Start_PowerButtonAction` (`REG_DWORD`): power button default action (`sub_5C0E80`, `sub_5C1540`).
- `HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\StartPage2\CustomFolders` (`REG_BINARY` stream via `SHOpenRegStream2W`): serialized PIDL + 4-byte flags per custom folder (`sub_5BE980`, `sub_5BE440`).

### Start Menu list items and right-pane links (table at `0x60DF38`, 30 entries, stride 72 bytes)

Loaded by `sub_5BCED0`, written by `sub_5BD7B0`, reset to defaults by `sub_5BD700`.
Scope rule in `sub_5BCED0` / `sub_5BD7B0`:
- `scope = 1`: read and write only `HKCU\SOFTWARE\StartIsBack`.
- `scope = 0`: read `HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\Advanced` first, then override with `HKCU\SOFTWARE\StartIsBack` if present; on write, delete from `Explorer\Advanced` and write to `HKCU\SOFTWARE\StartIsBack`.

All 30 entries are `REG_DWORD`:

| # | Group | Scope | Value name | Default | Options / values | Label / resource |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | All Programs | 1 | `Start_LargeAllAppsIcons` | `0` | `0` = off (S), `1` = `L`, `2` = `M` (checkbox on = `2`) | Use large icons |
| 2 | All Programs | 1 | `AllProgramsFlyout` | `0` | `0` = off, `1` = on | Display as flyout menu (Windows XP style) |
| 3 | All Programs | 1 | `StartMetroAppsFolder` | `1` | `1` = on, `2` = off | Display Modern apps in a folder |
| 4 | All Programs | 1 | `Start_SortOverride` | `10` | `10` = off, `0` = Items first, `1` = Folders first, `2` = No preference | Override sort order |
| 5 | General | 0 | `Start_NotifyNewApps` | `1` | `0` = off, `1` = on | Highlight newly installed programs |
| 6 | General | 0 | `Start_AutoCascade` | `1` | `0` = off, `1` = on | Open submenus when I pause on them with the mouse pointer |
| 7 | Search | 1 | `Start_LargeSearchIcons` | `0` | `0` = off, `1` = on | Use large icons |
| 8 | Search | 1 | `Start_AskCortana` | `0` | `0` = off, `1` = on | Use search flyout for more results |
| 9 | Right side items | 1 | `HideUserFrame` | `0` | `0` = display picture (checked), `1` = hide picture | Display user account picture |
| 10 | Right side items | 1 | `Start_RightPaneIcons` | `2` | `2` = display glyph icons (checked), `0` = off | Display glyph icons |
| 11 | Right side items | 0 | `Start_ShowUser` | `1` | `0` = Don't display, `1` = Link, `2` = Menu | `%USERNAME%` |
| 12 | Right side items | 0 | `Start_ShowMyDocs` | `1` | `0` = Don't display, `1` = Link, `2` = Menu | Documents (`@shell32.dll,-34575`) |
| 13 | Right side items | 0 | `Start_ShowMyPics` | `1` | `0` = Don't display, `1` = Link, `2` = Menu | Pictures (`@shell32.dll,-34595`) |
| 14 | Right side items | 0 | `Start_ShowMyMusic` | `1` | `0` = Don't display, `1` = Link, `2` = Menu | Music (`@shell32.dll,-34584`) |
| 15 | Right side items | 0 | `Start_ShowVideos` | `0` | `0` = Don't display, `1` = Link, `2` = Menu | Videos (`@shell32.dll,-34620`) |
| 16 | Right side items | 0 | `Start_ShowDownloads` | `1` | `0` = Don't display, `1` = Link, `2` = Menu | Downloads (`@shell32.dll,-21798`) |
| 17 | Right side items | 1 | `Start_ShowSkyDrive` | `0` | `0` = Don't display, `1` = Link, `2` = Menu | OneDrive |
| 18 | Right side items | 0 | `StartMenuFavorites` | `0` | `0` = Don't display, `2` = Menu (`extra=2`) | Favorites (`@shell32.dll,-21796`) |
| 19 | Right side items | 0 | `Start_ShowRecentDocs` | `2` | `0` = Don't display, `2` = Menu (`extra=2`) | Recent Items (`@shell32.dll,-21797`) |
| 20 | Right side items | 0 | `Start_ShowNetPlaces` | `0` | `0` = Don't display, `1` = Link (`extra=1`) | Network (`@shell32.dll,-9217`) |
| 21 | Right side items | 0 | `Start_ShowNetConn` | `0` | `0` = Don't display, `1` = Link, `2` = Menu | Connect To (`@shell32.dll,-22049`) |
| 22 | Right side items | 0 | `Start_ShowMyComputer` | `1` | `0` = Don't display, `1` = Link, `2` = Menu | This PC / Computer (`@shell32.dll,-9216`) |
| 23 | Right side items | 0 | `Start_ShowControlPanel` | `1` | `0` = Don't display, `1` = Link, `2` = Menu | Control Panel (`@shell32.dll,-12712`) |
| 24 | Right side items | 0 | `Start_ShowPCSettings` | `1` | `0` = Don't display, `1` = Link, `2` = Menu | Settings (`SystemSettings.exe,-650`) |
| 25 | Right side items | 0 | `Start_AdminToolsRoot` | `0` | `0` = Don't display, `2` = Menu (`extra=2`) | Administrative Tools (`@shell32.dll,-22982`) |
| 26 | Right side items | 0 | `Start_ShowPrinters` | `0` | `0` = Don't display, `1` = Link, `2` = Menu | Devices and Printers (`@shell32.dll,-17422`) |
| 27 | Right side items | 0 | `Start_ShowSetProgramAccessAndDefaults` | `0` | `0` = Don't display, `1` = Link (`extra=1`) | Default Programs (`@sud.dll,-1`) |
| 28 | Right side items | 1 | `Start_ShowTerminal` | `0` | `0` = Don't display, `1` = Link (`extra=1`) | Windows Terminal (`@explorer.exe,-22016`) |
| 29 | Right side items | 1 | `Start_ShowCommandPrompt` | `0` | `0` = Don't display, `1` = Link (`extra=1`) | Command Prompt (`@shell32.dll,-22022`) |
| 30 | Right side items | 0 | `Start_ShowRun` | `1` | `0` = Don't display, `1` = Link (`extra=1`) | Run (`@shell32.dll,-12710`) |

---

## 3. Blur, acrylic, tint color, opacity, and corner rounding (`TfrmAdvanced`, `TfrmMagic`)

### Start Menu and Taskbar appearance (`HKCU\SOFTWARE\StartIsBack`, `sub_5CE290`, `sub_5CEC00`, `sub_5CEF30`, `sub_5CF090`, `sub_5CF130`, `sub_5CF5C0`, `sub_5CF660`)

| Value name | Type | Default | Values and behavior |
| --- | --- | --- | --- |
| `StartMenuColor` | `REG_DWORD` | `0xFFFFFFFF` (`-1`) | Custom Start menu tint as Win32 `COLORREF` (`0x00BBGGRR`, via `ColorToRGB` in `sub_5A1D60`). `0xFFFFFFFF` = system default. Deleted when `StartMenuColoring` is unchecked (`sub_5CF130`). |
| `StartMenuAlpha` | `REG_DWORD` | `0x80` (128) or `0xFF` (255) | Opacity `0..255`. Default is `0x80` if `HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize\EnableTransparency != 0` (`sub_5A1560`), else `0xFF`. Deleted when `StartMenuColoring` is unchecked. |
| `StartMenuBlur` | `REG_DWORD` | `2` | `0` = `Clear`, `1` = `Blur`, `2` = `Acrylic`. Deleted when `StartMenuColoring` is unchecked. |
| `TaskbarColor` | `REG_DWORD` | `0xFFFFFFFF` (`-1`) | Custom taskbar tint as Win32 `COLORREF` (`0x00BBGGRR`). `0xFFFFFFFF` = system default. Deleted when `TaskbarColoring` is unchecked (`sub_5CF660`). |
| `TaskbarAlpha` | `REG_DWORD` | `0x80` (128) or `0xFF` (255) | Opacity `0..255`. Same `EnableTransparency` default rule as `StartMenuAlpha`. Deleted when `TaskbarColoring` is unchecked. |
| `TaskbarBlur` | `REG_DWORD` | `2` | `0` = `Clear`, `1` = `Blur`, `2` = `Acrylic`. Deleted when `TaskbarColoring` is unchecked. |
| `CustomColors` | `REG_SZ` | `""` | Saved custom palette entries for `TColorDialog` (`sub_5CEC00`). |
| `Disabled` | `REG_DWORD` | `0` | `0` = enabled, `1` = disable StartAllBack for current user (`sub_5CE290`, `sub_5CE080`). |
| `AutoUpdates` | `REG_DWORD` | `1` | `1` = auto updates enabled, `0` = disabled (`sub_5B7DA0`, `sub_5B69F0`). |

### Corner rounding and Dark Magic (`TfrmMagic`, `sub_5D2EE0`, `sub_5D2E40`, `sub_5D32F0`)

| Key and value name | Type | Default | Values and behavior |
| --- | --- | --- | --- |
| `HKCU\SOFTWARE\StartIsBack\DarkMagic` | `REG_DWORD` | `0` | `0` = off, `1` = enable Dark Magic styling (acrylic popup menus/tooltips, mica menu/status bars, shaded disabled windows). |
| `HKCU\SOFTWARE\StartIsBack\DarkMagic\Unround` | `REG_DWORD` | `0` | `0` = rounded corners (default), `1` = sharp corners. Broadcasts `WM_SETTINGCHANGE` `"DarkMagicUnround"` (when `1`) or `"DarkMagicRound"` (when `0`), plus `"SIBOrb"` to `Shell_TrayWnd`. |

Related Explorer keys edited from `TfrmAdvanced`:
- `HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\Advanced\Start_TrackProgs` (`REG_DWORD`, default `1`).
- `HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\Advanced\Start_TrackDocs` (`REG_DWORD`, default `1`).
- `HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\Advanced\Start_JumpListItems` (`REG_DWORD`, default `13` (`0xD`); `sub_5CE110` also mirrors value to `JumpListItems_Maximum`).

---

## 4. Taskbar settings (`TfrmTaskbar`, `sub_5C9DD0`, `sub_5C8510`, `sub_5C85C0`, `sub_5C8EB0`, `sub_5C9180`, `sub_5C93B0`, `sub_5C9490`)

### `HKCU\SOFTWARE\StartIsBack` Taskbar values

| Value name | Type | Default | Values and behavior |
| --- | --- | --- | --- |
| `LegacyTaskbar` | `REG_DWORD` | `1` | `1` = Use enhanced classic taskbar (checked), `0` = native Win11 taskbar (`sub_5C8510`). |
| `TaskbarStyle` | `REG_SZ` | `""` | Taskbar visual style from `<InstallDir>\Styles\*.msstyles`: `""` = `Default` (Win11), `"Plain8.msstyles"` (Plain8/Win10), `"Windows 7.msstyles"` (Win7), or custom `.msstyles` (`sub_5C8760`, `sub_5C85C0`). |
| `OrbBitmap` | `REG_SZ` | `""` | Full path to Start button orb file (`.bmp`, `.png`, `.svg`, `.orb`), or `""` for default (`sub_5C9710`, `sub_5CAB00`). |
| `TaskbarLargerIcons` | `REG_DWORD` | `0` | Icon size combo (`['S', 'M', 'L', 'XL']`, index `0..3`): paired with `Explorer\Advanced\TaskbarSmallIcons`. `S` (idx 0) -> `TaskbarSmallIcons=1, TaskbarLargerIcons=0`; `M` (idx 1, default) -> `TaskbarSmallIcons=0, TaskbarLargerIcons=0`; `L` (idx 2) -> `TaskbarSmallIcons=0, TaskbarLargerIcons=1`; `XL` (idx 3) -> `TaskbarSmallIcons=0, TaskbarLargerIcons=2` (`sub_5C9490`, `sub_5C9DD0`). |
| `TaskbarSpacierIcons` | `REG_DWORD` | `0` | Signed offset stored as `ItemIndex - 2` for `['XS', 'S', 'M', 'L', 'XL']`: `-2` (`0xFFFFFFFE`) = `XS`, `-1` (`0xFFFFFFFF`) = `S`, `0` = `M` (default), `1` = `L`, `2` = `XL` (`sub_5C93B0`, `sub_5C9DD0`). |
| `TaskbarTranslucentEffect` | `REG_DWORD` | `0` | Bitmask (`sub_5C8EB0`, `sub_5C9DD0`): bit 0 (`0x1`) = Dynamic transparency, bit 1 (`0x2`) = Segments mode (`0` = off, `1` = dynamic transparency only, `2` = segments only, `3` = both). |
| `TaskbarOneSegment` | `REG_DWORD` | `0` | Segment layout when Segments enabled: `0` = Up to three segments, `1` = Just central segment (`sub_5C8EB0`). |
| `TaskbarCenterIcons` | `REG_DWORD` | `0` | `0` = left-aligned (unchecked), `1` = Centered separately from start button, `2` = Centered together with start button (`sub_5C8EB0`, `sub_5C9DD0`). |
| `FatTaskbar` | `REG_DWORD` | `0` | Plumpness (`sub_5C8EB0`, `sub_5C9DD0`): `0` = off, `1` = `Buffer`, `2` = `Aura`. |
| `TaskbarGrouping` | `REG_DWORD` | `1` | `1` = normal grouping (uses `TaskbarGlomLevel` `0..3`), `0` = `Never group` (combo index `4` in `sub_5C9180`). |

Related Explorer Taskbar values (`HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\Advanced`):
- `TaskbarSmallIcons` (`REG_DWORD`, default `0`): `1` when icon size is `S`, `0` for `M`/`L`/`XL`.
- `TaskbarGlomLevel` (`REG_DWORD`, default `0`): `0` = Always, hide labels; `1` = When taskbar is full; `2` = Never; `3` = Never, hide labels.
- `MMTaskbarGlomLevel` (`REG_DWORD`, default `0`): same `0..3` values for secondary taskbars.

---

## 5. System Tray and Clock settings (`TfrmTray`, `sub_5D5580`, `sub_5D6FC0`, `sub_5D70F0`, `sub_5D7300`, `sub_5D73E0`, `sub_5D7E30`, `sub_5D8070`, `sub_5D8700`, `sub_5D87E0`)

### `HKCU\SOFTWARE\StartIsBack` Tray and Clock values

| Value name | Type | Default | Values and behavior |
| --- | --- | --- | --- |
| `SysTrayStyle` | `REG_DWORD` | `0` | Flyout and corner icon style (`sub_5D5580`, `sub_5D87E0`): `0` = `Windows 11`, `1` = `Windows 10`, `2` = `Windows 7`. |
| `SysTraySpacierIcons` | `REG_DWORD` | `0` | Tray icon margins (`['XS', 'S', 'M', 'L', 'XL']`), stored as `ItemIndex - 2`: `-2` = `XS`, `-1` = `S`, `0` = `M` (default), `1` = `L`, `2` = `XL` (`sub_5D8700`). |
| `MinimalSecondarySysTray` | `REG_DWORD` | `0` | Secondary taskbar tray mode (`sub_5D6DC0`, `sub_5D5580`): `0` = full tray (`On`), `1` = minimal (`Off`). |
| `SysTrayClockFormat` | `REG_DWORD` | `0` | Clock format bitmask (`sub_5D6FC0`, `sub_5D8070`): bit 0 (`0x1`) = show Day of week (`mnDay`), bit 1 (`0x2`) = show Short Date (`mnShortDate`). |
| `SysTrayClockFont` | `REG_BINARY` | absent (system default) | 92-byte `LOGFONTW` struct normalized to 96 DPI (`lfHeight = MulDiv(lfHeight, 96, dpi)` in `sub_5D7E30`). Deleted by `sub_5D70F0` to restore default font. |
| `SysTrayLocation` | `REG_DWORD` | `1` | `1` = show Location icon, `0` = hide. |
| `SysTrayMicrophone` | `REG_DWORD` | `1` | `1` = show Microphone icon, `0` = hide. |
| `SysTrayVolume` | `REG_DWORD` | `1` | `1` = show Volume icon, `0` = hide. |
| `SysTrayNetwork` | `REG_DWORD` | `1` | `1` = show Network icon, `0` = hide. |
| `SysTrayPower` | `REG_DWORD` | `1` | `1` = show Power/Battery icon, `0` = hide. |
| `SysTrayInputSwitch` | `REG_DWORD` | `1` | `1` = show Input indicator icon, `0` = hide. |
| `TaskbarControlCenter` | `REG_DWORD` | `0` | `0` = hide Control Center icon, `1` = show. |
| `LegacyBattery` | `REG_DWORD` | `0` | `0` = new battery icons (`mnLegacyBattery` checked), `1` = legacy battery icon (`sub_5D7300`, `sub_5D8070`). |

Related Windows Tray/Clock values read and written by `TfrmTray`:
- `HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\Advanced\ShowSecondsInSystemClock` (`REG_DWORD`, default `0`).
- `HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\Advanced\ShowSystrayDateTimeValueName` (`REG_DWORD`, default `1`).
- `HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\Advanced\ShowNotificationIcon` (`REG_DWORD`, default `1`).
- `HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\Advanced\TaskbarSd` (`REG_DWORD`, default `1`, Show Desktop button).
- `HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\Advanced\ShowTaskViewButton` (`REG_DWORD`, default `1`).
- `HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\Advanced\TaskbarDa` (`REG_DWORD`, default `1`, Widgets).
- `HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\Advanced\TaskbarAl` (`REG_DWORD`, default `1`, Widgets alignment: `0` = left, `1` = right).
- `HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\EnableAutoTray` (`REG_DWORD`, default `1`; unchecked = `1`, "Always show all app icons" checked = `0`).
- `HKCU\Software\Microsoft\Windows\CurrentVersion\Search\SearchboxTaskbarMode` (`REG_DWORD`, default `2`: `0` = hidden, `1` = icon, `2` = box).
- `HKCU\Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\TrayNotify\SystemTrayChevronVisibility` (`REG_DWORD`, default `1`).
- `HKCU\Control Panel\Bluetooth\Notification Area Icon` (`REG_DWORD`, default `1`).
- `HKCU\Software\Microsoft\Windows\CurrentVersion\PenWorkspace\PenWorkspaceButtonDesiredVisibility` (`REG_DWORD`, default `0`).
- `HKCU\Software\Microsoft\TabletTip\1.7\TipbandDesiredVisibility` (`REG_DWORD`, default `2`: `0` = never, `1` = always, `2` = auto).

---

## 6. Explorer settings (`TfrmExplorer`, `sub_5CBCD0`, `sub_5CB740`, `sub_5CB960`, `sub_5CC4B0`..`sub_5CC7F0`)

All values live under `HKCU\SOFTWARE\StartIsBack` (`REG_DWORD`):

| Value name | Type | Default | Values and behavior |
| --- | --- | --- | --- |
| `FrameStyle` | `REG_DWORD` | `1` | Explorer top chrome style (`off_60F8A0`): `0` = `Win11 Command Bar`, `1` = `Win10 Ribbon UI`, `2` = `Win7 Command Bar`. |
| `NavBarGlass` | `REG_DWORD` | `1` | `1` = Mica effect on top (checked), `0` = off. |
| `OldSearch` | `REG_DWORD` | `1` | `1` = Classic search box (checked), `0` = Win11 search box. |
| `NoXAMLMenus` | `REG_DWORD` | `1` | `1` = Classic context menus (checked), `0` = Win11 XAML context menus. |
| `BottomDetails` | `REG_DWORD` | `0` | `1` = Details pane on bottom, `0` = off. Toggling also writes `Explorer\Advanced\ShowStatusBar = 1 - BottomDetails` and runs `sub_5ADA50` (`sub_5CB740`). |
| `DriveGrouping` | `REG_DWORD` | `0` | `1` = Classic drive grouping, `0` = default. |
| `RestyleControls` | `REG_DWORD` | `0` | `1` = Colorize everything with accent color, `0` = off. |
| `UndeadControlPanel` | `REG_DWORD` | `1` | `1` = Restore Control Panel applets (checked), `0` = off. |
| `RestyleIcons` | `REG_DWORD` | `1` | `1` = New icons (checked), `0` = off. |
