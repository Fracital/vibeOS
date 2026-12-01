# Clock (clock) features

Area clock, 2026-11-28. Upstream paths are under xfce4-panel e801d6e2; JS
paths are under src/xfce/panel. Tests are in clock.test.mjs (and the fuzzy
and binary rows of models.test.mjs). Defaults are the values the object has
when xfconf holds no value: the C init values, which differ from the
GParamSpec default for show-military, show-meridiem and show-inactive in LCD
mode.

## xfconf properties (/plugins/plugin-N/...)

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| mode (uint 0-4, 2: analog, binary, digital, fuzzy, LCD) | plugins/clock/clock.c:250 | plugins/clock/clock.ts:ClockPlugin.set, setMode | works | clock modes keep their own init defaults for shared property names |
| tooltip-format (string, "%A %d %B %Y") | plugins/clock/clock.c:259 | plugins/clock/clock.ts:ClockPlugin.tooltip | works | the tooltip runs only while the pointer is over the clock |
| rotate-vertically (bool, TRUE) | plugins/clock/clock.c:266 | plugins/clock/clock.ts:ClockPlugin.setMode | works | vertical panels rotate labels only with rotate-vertically |
| command (string, "") | plugins/clock/clock.c:273 | plugins/clock/clock.ts:ClockPlugin.buttonPressEvent | works | a click runs the command line in the guest and reports failures |
| show-week-numbers (bool, TRUE) | plugins/clock/clock.c:279 | plugins/clock/clock.view.ts:ClockView.setCalendarOptions | works | none (view) |
| time-config-tool (string, "time-admin") | plugins/clock/clock.c:286 | plugins/clock/clock.ts:ClockPlugin.configureConfigToolChanged | works | Time settings follows the configuration tool on the guest PATH |
| timezone (string, "" for local) | plugins/clock/clock-time.c:92 | plugins/clock/clock-time.ts:ClockTime.timezone, resolveTimeZone | works | clock time zones: constant offsets, tz database zones and the local zone; guest zoneinfo decides g_time_zone_new_identifier and the local zone |
| show-seconds (bool, FALSE; analog, binary, LCD) | plugins/clock/clock-analog.c:146, clock-binary.c:143, clock-lcd.c:160 | plugins/clock/clock-analog.ts, clock-binary.ts, clock-lcd.ts setPropertyValue | works | clock modes keep their own init defaults for shared property names |
| show-military (bool; analog FALSE, LCD TRUE) | plugins/clock/clock-analog.c:153, clock-lcd.c:167 | plugins/clock/clock-analog.ts:XfceClockAnalog, clock-lcd.ts:XfceClockLcd | works | clock modes keep their own init defaults for shared property names |
| binary-mode (uint 0-2, 0: decimal, sexagesimal, binary time) | plugins/clock/clock-binary.c:150 | plugins/clock/clock-binary.ts:XfceClockBinary | works | binary clock preserves decimal, sexagesimal and day fraction modes (models.test.mjs) |
| show-inactive (bool; binary TRUE, LCD FALSE) | plugins/clock/clock-binary.c:157, clock-lcd.c:188 | plugins/clock/clock-binary.ts, clock-lcd.ts | works | clock modes keep their own init defaults for shared property names |
| show-grid (bool, FALSE; binary) | plugins/clock/clock-binary.c:164 | plugins/clock/clock-binary.ts:binaryRects | works | graphic clock modes use upstream angles, bit geometry, sizes and LCD digit sequence |
| show-meridiem (bool, FALSE; LCD) | plugins/clock/clock-lcd.c:174 | plugins/clock/clock-lcd.ts:XfceClockLcd | works | graphic clock modes use upstream angles, bit geometry, sizes and LCD digit sequence |
| flash-separators (bool, FALSE; LCD, ticks every second) | plugins/clock/clock-lcd.c:181 | plugins/clock/clock-lcd.ts:XfceClockLcd.setPropertyValue | works | clock modes keep their own init defaults for shared property names |
| fuzziness (uint 0-2, 0: five minutes, fifteen minutes, part of day) | plugins/clock/clock-fuzzy.c:187 | plugins/clock/clock-fuzzy.ts:XfceClockFuzzy | works | clock plugin binds xfconf values in order with the upstream defaults; fuzzy clock minute boundaries and midnight wrap (models.test.mjs) |
| digital-layout (uint 0-3, 0: date then time, time then date, date, time) | plugins/clock/clock-digital.c:100 | plugins/clock/clock-digital.ts:XfceClockDigital.updateLayout | works | clock plugin binds xfconf values in order with the upstream defaults |
| digital-time-format (string, "%R") | plugins/clock/clock-digital.c:146 | plugins/clock/clock-digital.ts:XfceClockDigital.update | works | clock plugin binds xfconf values in order with the upstream defaults |
| digital-date-format (string, "%Y-%m-%d") | plugins/clock/clock-digital.c:132 | plugins/clock/clock-digital.ts:XfceClockDigital.update | works | clock plugin binds xfconf values in order with the upstream defaults |
| digital-time-font, digital-date-font (string, "Sans Regular 8") | plugins/clock/clock-digital.c:139, 125 | plugins/clock/clock.view.ts:ClockView.update (font-description) | works | clock plugin binds xfconf values in order with the upstream defaults |
| digital-format (string, read once from 4.10, migrated to time-only layout and written back) | plugins/clock/clock-digital.c:373 | plugins/clock/clock-digital.ts:XfceClockDigital.anchored | works | digital-format from 4.10 migrates to a time only layout and is written back |
| out of range or mistyped values ignored with a warning | glib g_object_set_property | plugins/clock/clock-widget.ts:validClockValue | works | clock plugin binds xfconf values in order with the upstream defaults |

## Pointer, menu and calendar

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| left or middle press toggles the calendar window | plugins/clock/clock.c:481 | plugins/clock/clock.view.ts:ClockView.buttonPressEvent | works | a click runs the command line in the guest and reports failures (worker half) |
| left or middle press runs command instead when set | plugins/clock/clock.c:500 | plugins/clock/clock.ts:ClockPlugin.buttonPressEvent | works | a click runs the command line in the guest and reports failures |
| "Failed to execute clock command" error dialog | plugins/clock/clock.c:508 | plugins/clock/clock.ts:ClockPlugin.spawnCommandLine, panel.view.ts plugin-error | works | a click runs the command line in the guest and reports failures |
| right press opens the plugin menu | plugins/clock/clock.c:519 | panel.view.ts:pluginMenu (contextmenu) | works | none (view) |
| calendar: heading, day names, week numbers, today's date selected in the clock's zone | plugins/clock/clock.c:1360, 1421 | plugins/clock/clock.view.ts:ClockView.calendarShow, setCalendarOptions | works | none (view; vgtk GtkCalendar) |
| calendar window placed next to the plugin on the panel's side | libxfce4panel/xfce-panel-plugin.c:2613, 2987 | vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.popupWindowReposition, positionWidget | works | libpanel.test.mjs: popup_window: hints, position at the plugin, grab, Escape and outside press hide it, autohide blocked while shown |
| calendar hides on a press outside it or Escape, button untoggles | libxfce4panel/xfce-panel-plugin.c:2892, 2908; plugins/clock/clock.c:1349 | vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.popupWindowKeyPressEvent, popupWindowButtonPressEvent; clock.view.ts:ClockView.calendarHide | works (a press on the panel itself reaches the panel, as the owner_events grab delivers it; browser smoke pending) | libpanel.test.mjs: popup_window: hints, position at the plugin, grab, Escape and outside press hide it, autohide blocked while shown |
| panel autohide blocked while the calendar shows | libxfce4panel/xfce-panel-plugin.c:3100 | vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.popupWindow, popupWindowHide | works | libpanel.test.mjs: popup_window: hints, position at the plugin, grab, Escape and outside press hide it, autohide blocked while shown |
| calendar hides when a command is set | plugins/clock/clock.c:408 | plugins/clock/clock.view.ts:ClockView.update | works | none (view) |
| tooltip with tooltip-format, refreshed while hovered | plugins/clock/clock.c:454, 1401 | plugins/clock/clock.ts:ClockPlugin.enterNotifyEvent, tooltip | works | the tooltip runs only while the pointer is over the clock |
| tooltip markup (bold and so on) | plugins/clock/clock.c:1408 | plugins/clock/clock.view.ts:ClockView.update, tooltipMarkup | works | vgtk tooltipQuery (markup rendering); the clock view is not unit tested |
| menu item "Time settings", insensitive with a tooltip when the tool is not on PATH | plugins/clock/clock.c:326, 1042 | plugins/clock/clock.view.ts:ClockView.menuItems, clock.ts:configureConfigToolChanged | works | Time settings follows the configuration tool on the guest PATH |
| "Time settings" runs time-config-tool, error "Failed to execute command" | plugins/clock/clock.c:1070 | plugins/clock/clock.ts:ClockPlugin.configureRunConfigTool | works | Time settings follows the configuration tool on the guest PATH |
| menu item "Properties" | plugins/clock/clock.c:547 | panel.view.ts:pluginMenu | works | none (view) |

## Timers

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| update at the next minute, then each minute | plugins/clock/clock-time.c:401 | plugins/clock/clock-time.ts:ClockTimeTimeout.setInterval | works | ClockTimeTimeout syncs to the next minute, then runs every minute |
| update at the next second when a format shows seconds (%c %N %r %s %S %T %X) | plugins/clock/clock-time.c:240, 406 | plugins/clock/clock-time.ts:intervalFromFormat | works | ClockTimeTimeout syncs to the next minute, then runs every minute |
| resync when the timeout drifts | plugins/clock/clock-time.c:279 | plugins/clock/clock-time.ts:ClockTimeTimeout.timeoutRunning | works | ClockTimeTimeout resyncs when it drifts and when the sleep monitor wakes |
| resync after suspend (logind or ConsoleKit PrepareForSleep) | plugins/clock/clock-sleep-monitor.c:135 | plugins/clock/clock-sleep-monitor.ts:ClockSleepDBusMonitor | works | sleep monitors: PrepareForSleep(false) and host clock jumps emit woke-up |
| resync after a browser or host suspend or clock change | (vibeOS) | plugins/clock/clock-sleep-monitor.ts:ClockSleepHostMonitor | works | sleep monitors: PrepareForSleep(false) and host clock jumps emit woke-up |

## Properties dialog (clock-dialog.glade)

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| Time zone entry, bound to timezone, error style for a name without a regular zoneinfo file | common/resources/clock-dialog.glade:165; plugins/clock/clock.c:878 | plugins/clock/clock-dialog.view.ts:ClockDialogView.validateEntryTz, clock.ts:validateTimezone | works | the dialog zone list walks zoneinfo and the entry check wants a regular file |
| Time zone completion from /usr/share/zoneinfo (no posix, right or linked directories), substring match | plugins/clock/clock.c:918, 1090 | plugins/clock/clock-dialog.view.ts:ZoneCompletion, clock.ts:configureZoneinfoModel | works | the dialog zone list walks zoneinfo and the entry check wants a regular file |
| Configuration tool entry | common/resources/clock-dialog.glade:193 | plugins/clock/clock-dialog.view.ts:ClockDialogView | works | none (view) |
| Show week numbers check | common/resources/clock-dialog.glade:285 | plugins/clock/clock-dialog.view.ts:ClockDialogView | works | none (view) |
| Command entry | common/resources/clock-dialog.glade:256 | plugins/clock/clock-dialog.view.ts:ClockDialogView | works | none (view) |
| Layout combo (mode), mode specific options shown | common/resources/clock-dialog.glade:394; plugins/clock/clock.c:659 | plugins/clock/clock-dialog.view.ts:configurePluginModeChanged, clock.ts:modeActive | works | properties dialog shows the mode widgets of clock_plugin_configure_plugin_mode_changed |
| Tooltip format presets with previews, separator, Custom Format entry | plugins/clock/clock.c:177, 957 | plugins/clock/clock-dialog.view.ts:configurePluginChooserFill | works | none (view) |
| Digital layout combo, Date and Time groups shown per layout | common/resources/clock-dialog.glade:852; plugins/clock/clock.c:752 | plugins/clock/clock-dialog.view.ts:digitalLayoutChanged | works | none (view) |
| Digital time and date format presets, Custom Format entry with error style | plugins/clock/clock.c:184, 195, 843 | plugins/clock/clock-dialog.view.ts:configurePluginChooserFill, validateEntryText | works | none (view) |
| Digital time and date font buttons | common/resources/clock-dialog.glade:726, 831 | plugins/clock/clock-dialog.view.ts:font, fontsReady | works | none (view; needs PlatformServices.fonts, absent, so the chooser lists no fonts) |
| Binary mode combo, show seconds, 24-hour, flash separators, AM/PM, inactive, grid checks | common/resources/clock-dialog.glade:447-619 | plugins/clock/clock-dialog.view.ts:check, combo | works | none (view) |
| Fuzziness scale 0 to 2 | common/resources/clock-dialog.glade:43, 569 | plugins/clock/clock-dialog.view.ts:ClockDialogView (GtkScale) | works | none (view) |
| Help button opens docs.xfce.org/xfce/xfce4-panel/clock | common/resources/clock-dialog.glade:119 | panel.worker.ts plugin-help | works | none |
| secondary help icons with tooltips on entries | common/resources/clock-dialog.glade:170 | plugins/clock/clock-dialog.view.ts:entry | works | none (view) |
| mnemonics (Time_zone, Co_mmand, ...) | common/resources/clock-dialog.glade:183 | plugins/clock/clock-dialog.view.ts:label, check (use-underline) | works | vgtk mnemonicUnderline; the labels have no mnemonic-widget in the glade, so as in GTK their Alt key finds no target; the check buttons toggle |

## Files read

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| /usr/share/zoneinfo/<name> or $TZDIR, TZif check | glib gtimezone.c zone_info_unix | plugins/clock/clock-time.ts:resolveTimeZone | works | guest zoneinfo decides g_time_zone_new_identifier and the local zone |
| TZ and /etc/localtime for the local zone | glib gtimezone.c zone_identifier_unix | plugins/clock/clock-time.ts:guestLocalZone | works | guest zoneinfo decides g_time_zone_new_identifier and the local zone |
| /run/systemd/seats/ (logind running check) | plugins/clock/clock-sleep-monitor.c:41 | plugins/clock/clock-sleep-monitor.ts:clockSleepDBusMonitorCreate | works | none |
| PATH lookup of time-config-tool | plugins/clock/clock.c:1054 | plugins/clock/clock.ts:findProgramInPath | works | Time settings follows the configuration tool on the guest PATH |
| clock.desktop: Name Clock, Comment "What time is it?", Icon org.xfce.panel.clock | plugins/clock/clock.desktop.in.in:3 | plugin-properties.view.ts:pluginTitles (name only) | missing | the Add New Items dialog shows only the name, not the comment or icon (item dialog area) |

## D-Bus

| feature | upstream (file:line) | JS (file:symbol) | status | how checked |
| --- | --- | --- | --- | --- |
| system bus org.freedesktop.login1.Manager PrepareForSleep | plugins/clock/clock-sleep-monitor.c:210 | plugins/clock/clock-sleep-monitor.ts:newProxyForBus | excluded | PlatformServices has no system bus; the guest runs no logind |
| system bus org.freedesktop.ConsoleKit.Manager PrepareForSleep | plugins/clock/clock-sleep-monitor.c:221 | plugins/clock/clock-sleep-monitor.ts:newProxyForBus | excluded | as above; the guest runs no ConsoleKit |
