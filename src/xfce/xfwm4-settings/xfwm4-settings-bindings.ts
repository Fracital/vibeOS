// xfwm4 4.20, settings-dialogs/xfwm4-settings.c, 7cadce332: xfconf binding declarations.
import type { Binding } from './bindings.ts';
export const bindings: readonly Binding[] = [
	{key: 'theme', signature: 's', fallback: "Default"},
	{key: 'title_alignment', signature: 's', fallback: "left"},
	{key: 'button_layout', signature: 's', fallback: "O|HMC"},
	{key: 'double_click_action', signature: 's', fallback: "maximize"},
	{key: 'title_font', signature: 's', fallback: "Open Sans 10"},
	{key: 'focus_delay', signature: 'i', fallback: 250},
	{key: 'raise_delay', signature: 'i', fallback: 250},
	{key: 'raise_on_click', signature: 'b', fallback: true},
	{key: 'raise_on_focus', signature: 'b', fallback: false},
	{key: 'focus_new', signature: 'b', fallback: true},
	{key: 'click_to_focus', signature: 'b', fallback: true},
	{key: 'snap_width', signature: 'i', fallback: 12},
	{key: 'wrap_resistance', signature: 'i', fallback: 10},
	{key: 'box_move', signature: 'b', fallback: false},
	{key: 'box_resize', signature: 'b', fallback: false},
	{key: 'wrap_workspaces', signature: 'b', fallback: false},
	{key: 'wrap_windows', signature: 'b', fallback: true},
	{key: 'snap_to_border', signature: 'b', fallback: true},
	{key: 'snap_to_windows', signature: 'b', fallback: false},
];
