// xfwm4 4.20.0, settings-dialogs/tweaks-settings.c: xfconf binding
// declarations in wm_tweaks_dialog_configure_widgets order. Unset values
// are the xfwm4-tweaks-dialog.glade defaults (no check is active, the
// placement adjustment is 75 and the opacity adjustments 90); a removed
// property gives the pspec default, FALSE or 0 (every lower bound is 0).
import type { Binding } from './bindings.ts';
const check = (key: string): Binding => ({key, signature: 'b', fallback: false, removed: false});
const opacity = (key: string): Binding => ({key, signature: 'i', fallback: 90, removed: 0});
export const bindings: readonly Binding[] = [
	// tweaks-settings.c:249, 269, 278: xfconf_channel_get_string, read once
	{key: 'easy_click', signature: 's', fallback: 'Alt', once: true},
	{key: 'activate_action', signature: 's', fallback: 'bring', once: true},
	{key: 'placement_mode', signature: 's', fallback: 'center', once: true},
	check('cycle_minimum'),
	check('cycle_minimized'),
	check('cycle_hidden'),
	check('cycle_workspaces'),
	check('cycle_draw_frame'),
	check('cycle_raise'),
	// G_TYPE_INT bound to the check's boolean "active"
	{key: 'cycle_tabwin_mode', signature: 'i', fallback: false, removed: false},
	check('prevent_focus_stealing'),
	check('focus_hint'),
	check('raise_with_any_button'),
	check('borderless_maximize'),
	check('titleless_maximize'),
	check('tile_on_move'),
	check('snap_resist'),
	check('urgent_blink'),
	check('repeat_urgent_blink'),
	check('mousewheel_rollup'),
	check('toggle_workspaces'),
	check('scroll_workspaces'),
	check('wrap_layout'),
	check('wrap_cycle'),
	{key: 'placement_ratio', signature: 'i', fallback: 75, removed: 0},
	check('use_compositing'),
	check('unredirect_overlays'),
	check('cycle_preview'),
	check('show_frame_shadow'),
	check('show_popup_shadow'),
	check('show_dock_shadow'),
	check('zoom_desktop'),
	check('zoom_pointer'),
	opacity('frame_opacity'),
	opacity('resize_opacity'),
	opacity('move_opacity'),
	opacity('inactive_opacity'),
	opacity('popup_opacity'),
];
