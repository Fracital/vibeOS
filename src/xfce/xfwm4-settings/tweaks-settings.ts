// xfwm4 4.20, settings-dialogs/tweaks-settings.c, 7cadce332.
// Copyright (c) 2008 Stephan Arts <stephan@xfce.org>
// Copyright (c) 2008 Jannis Pohlmann <jannis@xfce.org>
// Copyright (c) 2008 Olivier Fourdan <olivier@xfce.org>
// GPL-2.0-or-later. GTK builder and signal connections live in the view.
// Skips cb_prevent_focus_stealing_check_button_toggled (#if 0),
// main's X11 window manager check, GtkPlug and GLib command line setup.
import { SettingsBindings, type SettingsChannel, type SettingMap, type SettingValue } from './bindings.ts';
import { bindings } from './tweaks-settings-bindings.ts';

export const modifierList = ['None', 'Alt', 'Control', 'Hyper', 'Meta', 'Shift', 'Super',
	'Mod1', 'Mod2', 'Mod3', 'Mod4', 'Mod5'] as const;

export class TweaksSettings {
	private readonly binding: SettingsBindings;
	private readonly channel: SettingsChannel;
	constructor(channel: SettingsChannel, publish: (values: SettingMap) => void) {
		this.channel = channel;
		this.binding = new SettingsBindings(channel, bindings, publish);
	}

	async cbEasyClickComboBoxChanged(index: number): Promise<void> {
		for (let n = 0; n < modifierList.length; n++) {
			if (index === n) await this.binding.set('easy_click', modifierList[n]);
		}
	}

	static cbUseCompositingCheckButtonToggled(active: boolean): boolean { return active; }

	async cbActivateActionBringRadioToggled(active: boolean): Promise<void> {
		if (active) await this.binding.set('activate_action', 'bring');
	}
	async cbActivateActionSwitchRadioToggled(active: boolean): Promise<void> {
		if (active) await this.binding.set('activate_action', 'switch');
	}
	async cbActivateActionNoneRadioToggled(active: boolean): Promise<void> {
		if (active) await this.binding.set('activate_action', 'none');
	}
	async cbActivatePlacementCenterRadioToggled(active: boolean): Promise<void> {
		if (active) await this.binding.set('placement_mode', 'center');
	}
	async cbActivatePlacementMouseRadioToggled(active: boolean): Promise<void> {
		if (active) await this.binding.set('placement_mode', 'mouse');
	}
	async cbUrgentBlinkButtonToggled(active: boolean): Promise<void> {
		await this.binding.set('repeat_urgent_blink', false);
		await this.binding.set('urgent_blink', active);
	}
	async cbTileOnMoveCheckToggled(active: boolean): Promise<void> {
		if (active) await this.channel.setProperty('/general/wrap_windows', false, 'b');
		await this.binding.set('tile_on_move', active);
	}
	async cbBorderlessMaximizeButtonToggled(active: boolean): Promise<void> {
		await this.binding.set('titleless_maximize', false);
		await this.binding.set('borderless_maximize', active);
	}

	async wmTweaksDialogConfigureWidgets(): Promise<void> { await this.binding.start(); }

	async set(key: string, value: SettingValue): Promise<void> {
		if (key === 'urgent_blink' && typeof value === 'boolean') return this.cbUrgentBlinkButtonToggled(value);
		if (key === 'tile_on_move' && typeof value === 'boolean') return this.cbTileOnMoveCheckToggled(value);
		if (key === 'borderless_maximize' && typeof value === 'boolean') return this.cbBorderlessMaximizeButtonToggled(value);
		if (key === 'easy_click' && !modifierList.some(item => item === value)) throw Error('Unknown modifier');
		if (key === 'activate_action' && !['bring', 'switch', 'none'].includes(String(value))) throw Error('Unknown activation action');
		if (key === 'placement_mode' && !['center', 'mouse'].includes(String(value))) throw Error('Unknown placement mode');
		await this.binding.set(key, value);
	}
	dispose(): void { this.binding.dispose(); }
}
