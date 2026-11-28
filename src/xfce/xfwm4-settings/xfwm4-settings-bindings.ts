// xfwm4 4.20, settings-dialogs/xfwm4-settings.c, 7cadce332: xfconf binding declarations.
// The fallback is what the widget shows while the property is absent at bind
// time: xfconf_g_property_bind (xfconf-binding.c:466-470) leaves the Glade or
// GTK default in place, and the custom property-changed handlers substitute
// "center" and "maximize" for an empty GValue (xfwm4-settings.c:1449-1452,
// 1575-1578). button_layout reads an empty GValue as no buttons, so only the
// Title button stays active (xfwm4-settings.c:1402).
import type { Binding, SettingValue } from './bindings.ts';
export const bindings: readonly Binding[] = [
	{key: 'theme', signature: 's', fallback: 'Default'},
	{key: 'title_alignment', signature: 's', fallback: 'center'},
	{key: 'button_layout', signature: 's', fallback: '|'},
	{key: 'double_click_action', signature: 's', fallback: 'maximize'},
	// GtkFontButton font-name default.
	{key: 'title_font', signature: 's', fallback: 'Sans 12'},
	// xfwm4-dialog.glade adjustment1 to adjustment4 values.
	{key: 'focus_delay', signature: 'i', fallback: 5},
	{key: 'raise_delay', signature: 'i', fallback: 5},
	{key: 'raise_on_click', signature: 'b', fallback: false},
	{key: 'raise_on_focus', signature: 'b', fallback: false},
	{key: 'focus_new', signature: 'b', fallback: false},
	// The first radio of the group is active, and the property-changed
	// handler selects it again for a non-boolean value.
	{key: 'click_to_focus', signature: 'b', fallback: true},
	{key: 'snap_width', signature: 'i', fallback: 20},
	{key: 'wrap_resistance', signature: 'i', fallback: 20},
	{key: 'box_move', signature: 'b', fallback: false},
	{key: 'box_resize', signature: 'b', fallback: false},
	{key: 'wrap_workspaces', signature: 'b', fallback: false},
	{key: 'wrap_windows', signature: 'b', fallback: false},
	{key: 'snap_to_border', signature: 'b', fallback: false},
	{key: 'snap_to_windows', signature: 'b', fallback: false},
];

// PropertyRemoved while open: xfconf-binding.c:377-397 sets the bound object
// property to its pspec default. RangeDebouncer "value" defaults to 0
// (range-debouncer.c:81-83), which gtk_range_set_value clamps to the
// adjustment lower bound 5. Keys not listed here keep their fallback, which
// already equals the pspec default (FALSE, "Sans 12") or the C substitute.
export const removedValues: Readonly<Record<string, SettingValue>> = {
	focus_delay: 5,
	raise_delay: 5,
	snap_width: 5,
	wrap_resistance: 5,
};
