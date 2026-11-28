// xfwm4 4.20.0, settings-dialogs/tweaks-settings.c, with
// wasm/xfce/patches/xfwm4-4.20.0-broadway.patch.
// Copyright (c) 2008 Stephan Arts <stephan@xfce.org>
// Copyright (c) 2008 Jannis Pohlmann <jannis@xfce.org>
// Copyright (c) 2008 Olivier Fourdan <olivier@xfce.org>
// GPL-2.0-or-later. GTK builder and signal connections live in the view;
// widget sensitivity follows the published values there. main and
// wm_tweaks_dialog_response are in port.ts. Skips
// cb_prevent_focus_stealing_check_button_toggled (#if 0) and the X11
// window manager check and GtkPlug of main.
import { SettingsBindings, type SettingsChannel, type SettingMap, type SettingValue } from './bindings.ts';
import { bindings } from './tweaks-settings-bindings.ts';

export const modifierList = ['None', 'Alt', 'Control', 'Hyper', 'Meta', 'Shift', 'Super',
	'Mod1', 'Mod2', 'Mod3', 'Mod4', 'Mod5'] as const;

export class TweaksSettings {
	private readonly binding: SettingsBindings;
	private readonly channel: SettingsChannel;
	constructor(channel: SettingsChannel, publish: (values: SettingMap) => void,
		warn?: (domain: string, message: string) => void) {
		this.channel = channel;
		// The toggled handlers are connected before the bindings
		// (tweaks-settings.c:287-326), so binding a value runs them.
		this.binding = new SettingsBindings(channel, bindings, values => publish(TweaksSettings.readOnce(values)),
			(key, value) => this.toggled(key, value), {notifyStart: true, warn});
	}

	// tweaks-settings.c cb_easy_click_combo_box_changed
	async cbEasyClickComboBoxChanged(index: number): Promise<void> {
		for (let n = 0; n < modifierList.length; n++) {
			if (index === n) await this.binding.set('easy_click', modifierList[n]);
		}
	}

	// tweaks-settings.c cb_use_compositing_check_button_toggled
	static cbUseCompositingCheckButtonToggled(active: boolean): boolean { return active; }

	// tweaks-settings.c cb_activate_action_bring_radio_toggled
	async cbActivateActionBringRadioToggled(active: boolean): Promise<void> {
		if (active) await this.binding.set('activate_action', 'bring');
	}
	// tweaks-settings.c cb_activate_action_switch_radio_toggled
	async cbActivateActionSwitchRadioToggled(active: boolean): Promise<void> {
		if (active) await this.binding.set('activate_action', 'switch');
	}
	// tweaks-settings.c cb_activate_action_none_radio_toggled
	async cbActivateActionNoneRadioToggled(active: boolean): Promise<void> {
		if (active) await this.binding.set('activate_action', 'none');
	}
	// tweaks-settings.c cb_activate_placement_center_radio_toggled
	async cbActivatePlacementCenterRadioToggled(active: boolean): Promise<void> {
		if (active) await this.binding.set('placement_mode', 'center');
	}
	// tweaks-settings.c cb_activate_placement_mouse_radio_toggled
	async cbActivatePlacementMouseRadioToggled(active: boolean): Promise<void> {
		if (active) await this.binding.set('placement_mode', 'mouse');
	}
	// tweaks-settings.c cb_urgent_blink_button_toggled: the repeat check is
	// cleared on every toggle, either way; its binding writes false when it
	// was set. The sensitivity half is in the view.
	async cbUrgentBlinkButtonToggled(_active: boolean): Promise<void> {
		await this.binding.setActive('repeat_urgent_blink', false);
	}
	// tweaks-settings.c cb_tile_on_move_check_toggled
	async cbTileOnMoveCheckToggled(active: boolean): Promise<void> {
		if (active) await this.channel.setProperty('/general/wrap_windows', false, 'b');
	}
	// tweaks-settings.c cb_borderless_maximize_button_toggled
	async cbBorderlessMaximizeButtonToggled(_active: boolean): Promise<void> {
		await this.binding.setActive('titleless_maximize', false);
	}

	// The "toggled" handlers of the checks, for a change from the user, from
	// the channel (external change or removal) or from the bind at launch.
	private async toggled(key: string, active: SettingValue): Promise<void> {
		if (typeof active !== 'boolean') return;
		if (key === 'borderless_maximize') await this.cbBorderlessMaximizeButtonToggled(active);
		else if (key === 'urgent_blink') await this.cbUrgentBlinkButtonToggled(active);
		else if (key === 'tile_on_move') await this.cbTileOnMoveCheckToggled(active);
	}

	// tweaks-settings.c:249-284: easy_click, activate_action and
	// placement_mode pick a widget state once, from these comparisons.
	static readOnce(values: SettingMap): SettingMap {
		const easyClick = modifierList.find(item => item === values.easy_click) ?? 'None';
		const activate = values.activate_action === 'switch' || values.activate_action === 'none' ? values.activate_action : 'bring';
		const placement = values.placement_mode === 'mouse' ? 'mouse' : 'center';
		return {...values, easy_click: easyClick, activate_action: activate, placement_mode: placement};
	}

	// tweaks-settings.c wm_tweaks_dialog_configure_widgets
	async wmTweaksDialogConfigureWidgets(): Promise<void> { await this.binding.start(); }

	async set(key: string, value: SettingValue): Promise<void> {
		if (key === 'easy_click' && !modifierList.some(item => item === value)) throw Error('Unknown modifier');
		if (key === 'activate_action' && !['bring', 'switch', 'none'].includes(String(value))) throw Error('Unknown activation action');
		if (key === 'placement_mode' && !['center', 'mouse'].includes(String(value))) throw Error('Unknown placement mode');
		await this.binding.set(key, value, () => this.toggled(key, value));
	}
	dispose(): void { this.binding.dispose(); }
}
