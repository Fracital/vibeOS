// xfwm4 4.20, settings-dialogs/tweaks-settings.c and xfwm4-tweaks-dialog.glade,
// 7cadce332. GPL-2.0-or-later. GTK Builder layout and view-side sensitivity.
import { GtkScrolledWindow, type ViewContext } from '../../vgtk/index.ts';
import { DialogView, box, label } from './dialog-view.ts';
import { modifierList, TweaksSettings } from './tweaks-settings.ts';
import type { SettingMap } from './bindings.ts';

export class TweaksSettingsView extends DialogView {
	constructor(context: ViewContext) {
		super(context);

		// Cycling tab
		const cycling = this.page('C_ycling');
		this.check(cycling, 'cycle_minimum', 'S_kip windows that have "skip pager"\nor "skip taskbar" properties set');
		this.check(cycling, 'cycle_minimized', 'Cycle _through minimized windows in most recently used order');
		this.check(cycling, 'cycle_hidden', '_Include hidden (i.e. iconified) windows');
		this.check(cycling, 'cycle_workspaces', 'Cycle _through windows on all workspaces');
		this.check(cycling, 'cycle_draw_frame', '_Draw frame around selected window while cycling');
		this.check(cycling, 'cycle_raise', '_Raise windows while cycling');
		this.check(cycling, 'cycle_tabwin_mode', 'Cycle through windows in a _list', true);

		// Focus tab
		const focus = this.page('_Focus');
		this.check(focus, 'prevent_focus_stealing', 'Activate foc_us stealing prevention');
		this.check(focus, 'focus_hint', 'Honor _standard ICCCM focus hint');
		focus.packStart(label('When a window raises itself:'));
		const activate = box(true, 6, 6);
		activate.setProperty('margin-start', 18);
		const bring = this.radio(activate, 'activate_action', '_Bring window on current workspace', 'bring');
		this.radio(activate, 'activate_action', "Switch to win_dow's workspace", 'switch', bring);
		this.radio(activate, 'activate_action', 'Do _nothing', 'none', bring);
		focus.packStart(activate);

		// Accessibility tab
		const accessibility = this.page('_Accessibility');
		const modifier = box(false, 12);
		modifier.packStart(label('Key used to _grab and move windows:'));
		this.combo(modifier, 'easy_click', modifierList.map(item => [item, item] as const));
		accessibility.packStart(modifier);
		this.check(accessibility, 'raise_with_any_button', '_Raise windows when any mouse button is pressed');
		this.check(accessibility, 'borderless_maximize', 'Hide frame of windows when ma_ximized');
		const titleless = this.check(accessibility, 'titleless_maximize', 'Hide title of windows when maximized');
		titleless.setProperty('margin-start', 18);
		this.check(accessibility, 'tile_on_move', 'Automatically _tile windows when moving toward the screen edge');
		this.check(accessibility, 'snap_resist', 'Use _edge resistance instead of window snapping');
		this.check(accessibility, 'mousewheel_rollup', 'Use mouse wheel on title bar to ro_ll up the window');
		this.check(accessibility, 'urgent_blink', "Notify of _urgency by making window's decoration blink");
		const repeat = this.check(accessibility, 'repeat_urgent_blink', 'Keep urgent windows _blinking repeatedly');
		repeat.setProperty('margin-start', 18);
		this.updateWith(values => {
			repeat.setSensitive(Boolean(values.urgent_blink));
			titleless.setSensitive(Boolean(values.borderless_maximize));
		});

		// Workspaces tab
		const workspaces = this.page('_Workspaces');
		this.check(workspaces, 'scroll_workspaces', 'Use the _mouse wheel on the desktop to switch workspaces');
		this.check(workspaces, 'toggle_workspaces', '_Remember and recall previous workspace\nwhen switching via keyboard shortcuts');
		this.check(workspaces, 'wrap_layout', 'Wrap workspaces depending on the actual desktop _layout');
		this.check(workspaces, 'wrap_cycle', 'Wrap workspaces when _the first or the last workspace is reached');

		// Placement tab
		const placement = this.page('_Placement');
		this.scale(placement, 'placement_ratio', '_Minimum size of windows to trigger smart placement:', 0, 100, 'Small', 'Large', false);
		placement.packStart(label('By default, place windows:'));
		const defaults = box(true, 6, 6);
		defaults.setProperty('margin-start', 18);
		const center = this.radio(defaults, 'placement_mode', 'At the c_enter of the screen', 'center');
		this.radio(defaults, 'placement_mode', 'U_nder the mouse pointer', 'mouse', center);
		placement.packStart(defaults);

		// Compositor tab
		const compositor = this.page('C_ompositor');
		this.check(compositor, 'use_compositing', '_Enable display compositing');
		const scroll = new GtkScrolledWindow({'hscrollbar-policy': 'never', 'vscrollbar-policy': 'automatic'});
		const options = box(true, 6);
		options.setProperty('margin-start', 12);
		scroll.add(options);
		compositor.packStart(scroll, true, true);
		this.updateWith((values: SettingMap) => scroll.setSensitive(TweaksSettings.cbUseCompositingCheckButtonToggled(Boolean(values.use_compositing))));
		this.check(options, 'unredirect_overlays', 'Display _fullscreen overlay windows directly');
		this.check(options, 'cycle_preview', 'Show windows preview in place of icons when cycling');
		this.check(options, 'show_popup_shadow', 'Show shadows under pop_up windows');
		this.check(options, 'show_dock_shadow', 'Show shadows under _dock windows');
		this.check(options, 'show_frame_shadow', 'Show shadows under _regular windows');
		this.check(options, 'zoom_desktop', 'Zoom desktop with mouse wheel');
		this.check(options, 'zoom_pointer', 'Zoom pointer along with the desktop');
		this.scale(options, 'frame_opacity', 'Opaci_ty of window decorations:', 0, 100, 'Transparent', 'Opaque');
		this.scale(options, 'inactive_opacity', 'Opacity of _inactive windows:', 0, 100, 'Transparent', 'Opaque');
		this.scale(options, 'move_opacity', 'Opacity of windows during _move:', 0, 100, 'Transparent', 'Opaque');
		this.scale(options, 'resize_opacity', 'Opacity of windows during resi_ze:', 0, 100, 'Transparent', 'Opaque');
		this.scale(options, 'popup_opacity', 'Opacity of popup wi_ndows:', 0, 100, 'Transparent', 'Opaque');

		this.mount();
	}
}
