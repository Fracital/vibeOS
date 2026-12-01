# Status: clock plugin (area clock)

Lines for PORT_STATUS.md, in upstream file order. Paths are relative to
src/xfce/panel/plugins/clock/. The worker holds ClockPlugin, ClockTime, the
timeouts and the five clock widget models; the view holds the toggle button,
the drawing and label children, the calendar window and the properties
dialog. The five widgets share the GObject half in clock-widget.ts:ClockWidget
(set validates against the GParamSpec and runs the C set_property switch).

## plugins/clock/clock-analog.c

- [x] `xfce_clock_analog_class_init` -> clock-analog.ts:analogSpecs, XfceClockAnalog (show-seconds and show-military specs; orientation pair is write-only in ClockWidget.set)
- [x] `xfce_clock_analog_init` -> clock-analog.ts:XfceClockAnalog field initializers and constructor
- [x] `xfce_clock_analog_set_property` -> clock-analog.ts:XfceClockAnalog.setPropertyValue
- [x] `xfce_clock_analog_get_property` -> clock-analog.ts:XfceClockAnalog.get
- [x] `xfce_clock_analog_finalize` -> clock-widget.ts:ClockWidget.destroy (frees the timeout)
- [x] `xfce_clock_analog_draw` -> clock-analog.ts:drawAnalog, clock-graphic.view.ts:AnalogView (GtkDrawingArea, foreground from the CSS color)
- [x] `xfce_clock_analog_draw_ticks` -> clock-analog.ts:drawTicks
- [x] `xfce_clock_analog_draw_pointer` -> clock-analog.ts:drawPointer
- [x] `xfce_clock_analog_get_preferred_width_for_height` -> clock-analog.ts:XfceClockAnalog.getPreferredWidthForHeight, clock-graphic.view.ts:graphicSize
- [x] `xfce_clock_analog_get_preferred_height_for_width` -> clock-analog.ts:XfceClockAnalog.getPreferredHeightForWidth, clock-graphic.view.ts:graphicSize
- [x] `xfce_clock_analog_get_request_mode` -> clock-analog.ts:XfceClockAnalog.getRequestMode
- [x] `xfce_clock_analog_update` -> clock-analog.ts:XfceClockAnalog.update (queue-draw reaches the view as a state message)
- [x] `xfce_clock_analog_new` -> clock-analog.ts:XfceClockAnalog.constructor

## plugins/clock/clock-binary.c

- [x] `xfce_clock_binary_class_init` -> clock-binary.ts:binarySpecs, XfceClockBinary
- [x] `xfce_clock_binary_init` -> clock-binary.ts:XfceClockBinary field initializers and constructor
- [x] `xfce_clock_binary_set_property` -> clock-binary.ts:XfceClockBinary.setPropertyValue
- [x] `xfce_clock_binary_get_property` -> clock-binary.ts:XfceClockBinary.get
- [x] `xfce_clock_binary_finalize` -> clock-widget.ts:ClockWidget.destroy
- [x] `xfce_clock_binary_algo_value` -> clock-binary.ts:algoValue
- [x] `xfce_clock_binary_draw_true_binary` -> clock-binary.ts:drawTrueBinary
- [x] `xfce_clock_binary_draw_binary` -> clock-binary.ts:drawBinary
- [x] `xfce_clock_binary_draw_binary_time` -> clock-binary.ts:drawBinaryTime
- [x] `xfce_clock_binary_draw` -> clock-binary.ts:binaryRects, clock-graphic.view.ts:SegmentedClockView.draw (SVG rectangles; CSS padding read as in gtk_style_context_get_padding)
- [x] `xfce_clock_binary_get_cols` -> clock-binary.ts:getCols
- [x] `xfce_clock_binary_get_rows` -> clock-binary.ts:getRows
- [x] `xfce_clock_binary_get_preferred_width_for_height` -> clock-binary.ts:binaryWidthForHeight, XfceClockBinary.getPreferredWidthForHeight
- [x] `xfce_clock_binary_get_preferred_height_for_width` -> clock-binary.ts:binaryHeightForWidth, XfceClockBinary.getPreferredHeightForWidth
- [x] `xfce_clock_binary_get_request_mode` -> clock-binary.ts:XfceClockBinary.getRequestMode
- [x] `xfce_clock_binary_update` -> clock-binary.ts:XfceClockBinary.update
- [x] `xfce_clock_binary_new` -> clock-binary.ts:XfceClockBinary.constructor

## plugins/clock/clock-digital.c

- [x] `xfce_clock_digital_class_init` -> clock-digital.ts:digitalSpecs, XfceClockDigital
- [x] `xfce_clock_digital_init` -> clock-digital.ts:XfceClockDigital field initializers (labels in the view: clock.view.ts:ClockView, homogeneous vertical GtkBox of centered GtkLabels)
- [x] `xfce_clock_digital_set_property` -> clock-digital.ts:XfceClockDigital.setPropertyValue (orientation sets the label angle)
- [x] `xfce_clock_digital_get_property` -> clock-digital.ts:XfceClockDigital.get
- [x] `xfce_clock_digital_finalize` -> clock-digital.ts:XfceClockDigital.destroy
- [x] `xfce_clock_digital_update` -> clock-digital.ts:XfceClockDigital.update (pango_parse_markup acceptance in pangoMarkupValid; the view's GtkLabel applies markup and the font description)
- [x] `xfce_clock_digital_update_layout` -> clock-digital.ts:XfceClockDigital.updateLayout, labels
- [x] `xfce_clock_digital_anchored` -> clock-digital.ts:XfceClockDigital.anchored, called from clock.ts:ClockPlugin.setMode (xfconf has-property from the stored values; the set writes back through ClockPlugin.bindProperties)
- [x] `xfce_clock_digital_new` -> clock-digital.ts:XfceClockDigital.constructor

## plugins/clock/clock-fuzzy.c

- [x] `xfce_clock_fuzzy_class_init` -> clock-fuzzy.ts:fuzzySpecs, XfceClockFuzzy
- [x] `xfce_clock_fuzzy_init` -> clock-fuzzy.ts:XfceClockFuzzy field initializers (justify center in clock.view.ts:ClockView labels)
- [x] `xfce_clock_fuzzy_set_property` -> clock-fuzzy.ts:XfceClockFuzzy.setPropertyValue
- [x] `xfce_clock_fuzzy_get_property` -> clock-fuzzy.ts:XfceClockFuzzy.get
- [x] `xfce_clock_fuzzy_finalize` -> clock-widget.ts:ClockWidget.destroy
- [x] `xfce_clock_fuzzy_update` -> clock-fuzzy.ts:fuzzyUpdate, XfceClockFuzzy.update (gettext contexts through the translate callback; no catalogs are loaded)
- [x] `xfce_clock_fuzzy_new` -> clock-fuzzy.ts:XfceClockFuzzy.constructor

## plugins/clock/clock-lcd.c

- [x] `xfce_clock_lcd_class_init` -> clock-lcd.ts:lcdSpecs, XfceClockLcd
- [x] `xfce_clock_lcd_init` -> clock-lcd.ts:XfceClockLcd field initializers (military TRUE, meridiem and inactive FALSE, unlike the spec defaults)
- [x] `xfce_clock_lcd_set_property` -> clock-lcd.ts:XfceClockLcd.setPropertyValue
- [x] `xfce_clock_lcd_get_property` -> clock-lcd.ts:XfceClockLcd.get
- [x] `xfce_clock_lcd_finalize` -> clock-widget.ts:ClockWidget.destroy
- [x] `xfce_clock_lcd_draw` -> clock-lcd.ts:lcdGlyphs, clock-graphic.view.ts:SegmentedClockView.draw (the push_group and CLEAR operator are an SVG mask; antialiased edges unverified)
- [x] `xfce_clock_lcd_get_ratio` -> clock-lcd.ts:lcdRatio, XfceClockLcd.getRatio
- [x] `xfce_clock_lcd_get_preferred_width_for_height` -> clock-lcd.ts:lcdWidthForHeight, XfceClockLcd.getPreferredWidthForHeight
- [x] `xfce_clock_lcd_get_preferred_height_for_width` -> clock-lcd.ts:lcdHeightForWidth, XfceClockLcd.getPreferredHeightForWidth
- [x] `xfce_clock_lcd_get_request_mode` -> clock-lcd.ts:XfceClockLcd.getRequestMode
- [x] `xfce_clock_lcd_draw_dots` -> clock-lcd.ts:lcdGlyphs (dots glyph), clock-graphic.view.ts:SegmentedClockView.draw (rint above size 10)
- [x] `xfce_clock_lcd_draw_digit` -> clock-lcd.ts:segmentPoints, clearPoints, numbers, clock-graphic.view.ts:SegmentedClockView.draw
- [x] `xfce_clock_lcd_update` -> clock-lcd.ts:XfceClockLcd.update
- [x] `xfce_clock_lcd_new` -> clock-lcd.ts:XfceClockLcd.constructor

## plugins/clock/clock-sleep-monitor.c

- [x] `clock_sleep_monitor_class_init` -> clock-sleep-monitor.ts:ClockSleepMonitor (woke-up signal by name)
- [x] `clock_sleep_monitor_init` -> clock-sleep-monitor.ts:ClockSleepMonitor.constructor (empty in C)
- [x] `clock_sleep_monitor_finalize` -> clock-sleep-monitor.ts:ClockSleepMonitor.finalize
- [x] `clock_sleep_dbus_monitor_class_init` -> clock-sleep-monitor.ts:ClockSleepDBusMonitor
- [x] `clock_sleep_dbus_monitor_init` -> clock-sleep-monitor.ts:ClockSleepDBusMonitor.constructor (empty in C)
- [x] `clock_sleep_dbus_monitor_finalize` -> clock-sleep-monitor.ts:ClockSleepDBusMonitor.finalize
- [x] `on_prepare_sleep_signal` -> clock-sleep-monitor.ts:ClockSleepDBusMonitor.onPrepareSleepSignal
- [x] `proxy_ready` -> clock-sleep-monitor.ts:ClockSleepDBusMonitor.proxyReady, newProxyForBus (GetNameOwner stands in for g_dbus_proxy_get_name_owner)
- [x] `clock_sleep_dbus_monitor_create` -> clock-sleep-monitor.ts:clockSleepDBusMonitorCreate (system bus injected; PlatformServices has none, so no proxy is kept, as in the guest which runs neither logind nor ConsoleKit)
- [x] `clock_sleep_monitor_create` -> clock-sleep-monitor.ts:clockSleepMonitorCreate, sleepMonitorFactories (vibeOS adds ClockSleepHostMonitor first: a host suspend or clock change moves the wall clock against performance.now)

## plugins/clock/clock-time.c

- [x] `clock_time_class_init` -> clock-time.ts:ClockTime (timezone property, time-changed signal by name)
- [x] `clock_time_init` -> clock-time.ts:ClockTime.constructor
- [x] `clock_time_finalize` -> clock-time.ts:ClockTime.finalize
- [x] `clock_time_get_property` -> clock-time.ts:ClockTime.timezone getter, get
- [x] `clock_time_set_property` -> clock-time.ts:ClockTime.timezone setter, set (g_time_zone_new_identifier is resolveTimeZone, run by ClockPlugin.create against the guest zoneinfo; NULL falls back to UTC)
- [x] `clock_time_get_time` -> clock-time.ts:ClockTime.getTime, dateTimeAt (local zone is guestLocalZone: TZ, then the /etc/localtime link, else UTC)
- [x] `clock_time_strdup_strftime` -> clock-time.ts:ClockTime.strdupStrftime, dateTimeFormat (g_date_time_format_utf8 translated from glib 2.86; C locale tables, Intl names for other LC_TIME values)
- [x] `clock_time_interval_from_format` -> clock-time.ts:intervalFromFormat
- [x] `clock_time_timeout_running` -> clock-time.ts:ClockTimeTimeout.timeoutRunning
- [x] `clock_time_timeout_destroyed` -> clock-time.ts:ClockTimeTimeout.timeoutDestroyed
- [x] `clock_time_timeout_sync` -> clock-time.ts:ClockTimeTimeout.timeoutSync
- [x] `clock_time_timeout_new` -> clock-time.ts:ClockTimeTimeout.constructor
- [x] `clock_time_timeout_set_interval` -> clock-time.ts:ClockTimeTimeout.setInterval (g_timeout_add_full is ClockTimeTimeout.addTimeout over ClockTimers)
- [x] `clock_time_timeout_restart` -> clock-time.ts:ClockTimeTimeout.restart
- [x] `clock_time_timeout_free` -> clock-time.ts:ClockTimeTimeout.free
- [x] `clock_time_new` -> clock-time.ts:ClockTime.constructor

## plugins/clock/clock.c

- [x] `clock_plugin_class_init` -> clock.ts:pluginSpecs, ClockPlugin (configure-plugin is clock-dialog.view.ts:ClockDialogView; size and request vfuncs below)
- [x] `clock_plugin_init` -> clock.ts:ClockPlugin.constructor, clock.view.ts:ClockView.constructor (clock-button toggle, relief none, button, enter and leave handlers on the button) and ClockView.menuItems ("Time settings" inserted by panel.view.ts pluginMenu)
- [x] `clock_plugin_get_property` -> clock.ts:ClockPlugin.get
- [x] `clock_plugin_set_property` -> clock.ts:ClockPlugin.set (the calendar hide for a new command is in clock.view.ts:ClockView.update)
- [x] `clock_plugin_leave_notify_event` -> clock.view.ts:ClockView.leaveNotifyEvent, clock.ts:ClockPlugin.leaveNotifyEvent
- [x] `clock_plugin_enter_notify_event` -> clock.view.ts:ClockView.enterNotifyEvent, clock.ts:ClockPlugin.enterNotifyEvent
- [x] `clock_plugin_button_press_event` -> clock.view.ts:ClockView.buttonPressEvent (calendar toggle, local), clock.ts:ClockPlugin.buttonPressEvent (command through shellParseArgv and launcher.spawn; errors as plugin-error dialogs)
- [x] `clock_plugin_construct` -> clock.ts:ClockPlugin.construct, bindProperties (panel_properties_bind; "Properties" is always in the JS plugin menu)
- [x] `clock_plugin_free_data` -> clock.ts:ClockPlugin.freeData, clock.view.ts:ClockView.destroy (calendar window)
- [x] `clock_plugin_size_changed` -> clock.ts:ClockPlugin.sizeChanged
- [x] `clock_plugin_mode_changed` -> clock.ts:ClockPlugin.modeChanged (a panel mode change reloads the plugin with the new mode)
- [x] `clock_plugin_get_preferred_height_for_width` -> clock.view.ts:ClockView (the button's own request; clock children request through setSizeRequest from graphicSize)
- [x] `clock_plugin_get_preferred_width_for_height` -> clock.view.ts:ClockView (as above)
- [x] `clock_plugin_get_request_mode` -> clock.ts:ClockPlugin.getRequestMode
- [x] `clock_plugin_configure_plugin_mode_changed` -> clock-dialog.view.ts:ClockDialogView.configurePluginModeChanged, clock.ts:modeActive
- [x] `clock_plugin_digital_layout_changed` -> clock-dialog.view.ts:ClockDialogView.digitalLayoutChanged
- [x] `clock_plugin_configure_plugin_chooser_changed` -> clock-dialog.view.ts:ClockDialogView.configurePluginChooserChanged
- [x] `clock_plugin_configure_plugin_chooser_separator` -> clock-dialog.view.ts:ClockDialogView.configurePluginChooserFill (GtkComboBoxText.setRowSeparatorFunc on the row with id "separator", the COLUMN_SEPARATOR row)
- [x] `clock_plugin_validate_format_specifier` -> clock-dialog.view.ts:ClockDialogView.validateFormatSpecifier
- [x] `clock_plugin_validate_entry_text` -> clock-dialog.view.ts:ClockDialogView.validateEntryText
- [x] `clock_plugin_validate_timezone` -> clock.ts:ClockPlugin.validateTimezone (guest file test), clock-dialog.view.ts:ClockDialogView.validateTimezone (error class)
- [x] `clock_plugin_validate_entry_tz` -> clock-dialog.view.ts:ClockDialogView.validateEntryTz
- [x] `clock_plugin_tz_match_func` -> clock.ts:tzMatch, clock-dialog.view.ts:ZoneCompletion.complete
- [x] `clock_plugin_configure_plugin_chooser_fill` -> clock-dialog.view.ts:ClockDialogView.configurePluginChooserFill
- [x] `clock_plugin_configure_plugin_free` -> clock-dialog.view.ts:ClockDialogView.destroy
- [x] `clock_plugin_configure_config_tool_changed` -> clock.ts:ClockPlugin.configureConfigToolChanged, findProgramInPath (looked up by ClockPlugin.create)
- [x] `clock_plugin_configure_run_config_tool` -> clock.ts:ClockPlugin.configureRunConfigTool
- [x] `clock_plugin_configure_zoneinfo_model_insert` -> clock.ts:ClockPlugin.zoneinfoModelInsert
- [x] `clock_plugin_configure_zoneinfo_model` -> clock.ts:ClockPlugin.configureZoneinfoModel, clock-dialog.view.ts:ClockDialogView.configureZoneinfoModel, zoneinfoReady
- [x] `clock_plugin_configure_plugin` -> clock-dialog.view.ts:ClockDialogView.constructor (clock-dialog.glade rebuilt with vgtk widgets; bindings sync from a ClockPlugin built on the stored values)
- [x] `clock_plugin_set_mode` -> clock.ts:ClockPlugin.setMode
- [x] `clock_plugin_calendar_hide` -> clock.view.ts:ClockView.calendarHide
- [x] `clock_plugin_calendar_show` -> clock.view.ts:ClockView.calendarShow (date from ClockState.calendar, in the clock's zone)
- [x] `clock_plugin_popup_calendar` -> clock.view.ts:ClockView.popupCalendar (gtk_window_new, then the clock XfcePanelPlugin's popupWindow, vgtk-panel/xfce-panel-plugin.ts:XfcePanelPlugin.popupWindow, through ClockPopupHost)
- [x] `clock_plugin_tooltip` -> clock.ts:ClockPlugin.tooltip, clock.view.ts:ClockView.update (gtk_widget_set_tooltip_markup; tooltipMarkup drops markup Pango rejects)
- [x] `clock_plugin_set_calendar_options` -> clock.view.ts:ClockView.setCalendarOptions
