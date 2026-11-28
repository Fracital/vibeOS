// xfce4-docklike-plugin 0.5.1, src/SettingsDialog.cpp and src/_dialogs.ui.
// GPL-3.0-or-later.
//
// The wasm build compiles without ENABLE_X11 (-Dx11=disabled), so popup ()
// hides c_onlyDisplayVisible, c_showPreviews and hotkeysFrame, and
// updateKeyComboActiveWarning is not compiled. The XfceTitledDialog is a
// GtkDialog: libxfce4ui 4.21 draws no subtitle for this dialog. vgtk has no
// GtkComboBoxText has-entry, so e_iconSize is its GtkEntry without the
// 16-128 preset list, and no GtkColorChooserDialog, so the color buttons
// open a small entry dialog that takes any gdk_rgba_parse text.
import { GtkBox, GtkCheckButton, GtkColorButton, GtkComboBoxText, GtkDialog, GtkEntry, GtkFrame, GtkGrid, GtkLabel } from '../../../../vgtk/index.ts';
import type { DockSettingName, DockSettingsState } from './docklike.ts';
import { numericOnly } from './helpers.ts';
import { minIconSize, maxIconSize } from './settings.ts';
import { rgbaParse, rgbaToString, type GdkRGBA } from './rgba.ts';

export class DocklikeSettingsDialog extends GtkDialog {
	private updating = false;
	private readonly checks = new Map<DockSettingName, GtkCheckButton>();
	private readonly combos = new Map<DockSettingName, GtkComboBoxText>();
	private readonly colors = new Map<DockSettingName, GtkColorButton>();
	private readonly customIndicatorColors: GtkGrid;
	private readonly iconSize: GtkEntry;

	constructor(settings: DockSettingsState, private readonly set: (name: DockSettingName, value: boolean | number | string) => void,
		help: () => void, private readonly presentChild: (dialog: GtkDialog) => void) {
		super({ title: 'Docklike Taskbar', resizable: false, 'icon-name': 'preferences-system', visible: true });
		// gtk_window_set_role (dialog, "xfce4-panel") has no DOM counterpart
		const content = this.getContentArea();
		content.setProperty('spacing', 2);

		const box = new GtkBox({ visible: true, orientation: 'vertical', spacing: 6 });
		box.element.style.padding = '6px';
		content.packStart(box, true, true);

		// =====================================================================

		const behavior = this.frame(box, 'Behavior');
		this.check(behavior, 0, 'noWindowsListIfSingle', 'Don\'t show the window list for a single window', settings);
		// window<->workspace association only works on X11
		this.check(behavior, 1, 'onlyDisplayVisible', 'Only show applications on the current workspace', settings).hide();
		this.check(behavior, 2, 'onlyDisplayScreen', 'Only show applications on the current display', settings);
		this.check(behavior, 3, 'showPreviews', 'Show preview thumbnails for open windows', settings).hide();
		this.check(behavior, 4, 'showWindowCount', 'Show the number of open windows (if more than 2)', settings);
		const middle = new GtkBox({ visible: true, orientation: 'horizontal', spacing: 6 });
		middle.packStart(new GtkLabel({ visible: true, label: 'Middle mouse button:', xalign: 0 }), false, false);
		middle.packStart(this.combo('middleButtonBehavior', ['Close all', 'Launch new instance', 'Do Nothing'], settings), false, false);
		behavior.attach(middle, 0, 5, 1, 1);

		// =====================================================================

		const appearance = this.frame(box, 'Appearance');
		const styles = ['Bars', 'Dots', 'Rectangles', 'Ciliora', 'Circles', 'None'];
		this.row(appearance, 0, 'Active indicator style:', this.combo('indicatorStyle', styles, settings));
		this.row(appearance, 1, 'Inactive indicator style:', this.combo('inactiveIndicatorStyle', styles, settings));
		this.row(appearance, 2, 'Indicator orientation:', this.combo('indicatorOrientation', ['Automatic', 'Bottom', 'Right', 'Top', 'Left'], settings));

		this.customIndicatorColors = new GtkGrid({ visible: true, 'row-spacing': 6, 'column-spacing': 12 });
		this.customIndicatorColors.setSensitive(!settings.indicatorColorFromTheme);
		this.row(this.customIndicatorColors, 0, 'Active indicator:', this.color('indicatorColor', settings.indicatorColor));
		this.row(this.customIndicatorColors, 1, 'Inactive indicator:', this.color('inactiveColor', settings.inactiveColor));
		this.check(appearance, 3, 'indicatorColorFromTheme', 'Get indicator color from theme', settings, active => {
			this.customIndicatorColors.setSensitive(!active);
		});
		appearance.attach(this.customIndicatorColors, 0, 4, 2, 1);

		this.iconSize = new GtkEntry({ visible: true, text: String(settings.iconSize) });
		this.iconSize.setSensitive(settings.forceIconSize);
		this.iconSize.connect('changed', () => {
			if (this.updating) return;
			const svalue = numericOnly(this.iconSize.getText());
			const value = Number('0' + svalue);
			this.set('iconSize', value);
			if (this.iconSize.getText() !== svalue) this.iconSize.setText(svalue);
			if (value < minIconSize || value > maxIconSize)
				this.iconSize.addCssClass('error');
			else
				this.iconSize.removeCssClass('error');
		});
		this.check(appearance, 5, 'forceIconSize', 'Force icon size:', settings, active => this.iconSize.setSensitive(active));
		appearance.attach(this.iconSize, 1, 5, 1, 1);

		// =====================================================================

		// hotkeysFrame is hidden without ENABLE_X11: Hotkeys.cpp is not compiled

		this.addButton('Help', 1);
		this.addButton('Close', 0);
		this.connect('response', (_: unknown, response: number) => {
			if (response === 1) {
				help();
				return;
			}
			this.hide();
			this.destroy();
		});
	}

	private frame(parent: GtkBox, label: string): GtkGrid {
		const frame = new GtkFrame({ visible: true, label, 'shadow-type': 'none', 'label-xalign': 0 });
		frame.setProperty('margin-bottom', 6);
		const grid = new GtkGrid({ visible: true, 'row-spacing': 6, 'column-spacing': 12, 'margin-start': 6, 'margin-end': 6 });
		frame.add(grid);
		parent.packStart(frame, false, true);
		return grid;
	}

	private row(grid: GtkGrid, top: number, label: string, control: GtkComboBoxText | GtkColorButton): void {
		grid.attach(new GtkLabel({ visible: true, label, xalign: 0 }), 0, top, 1, 1);
		grid.attach(control, 1, top, 1, 1);
	}

	private check(grid: GtkGrid, top: number, name: DockSettingName, label: string, settings: DockSettingsState, after?: (active: boolean) => void): GtkCheckButton {
		const button = new GtkCheckButton({ visible: true, label, active: settings[name] === true });
		button.connect('toggled', () => {
			if (this.updating) return;
			this.set(name, button.getActive());
			after?.(button.getActive());
		});
		grid.attach(button, 0, top, name === 'forceIconSize' ? 1 : 2, 1);
		this.checks.set(name, button);
		return button;
	}

	private combo(name: DockSettingName, items: string[], settings: DockSettingsState): GtkComboBoxText {
		const combo = new GtkComboBoxText({ visible: true });
		for (const item of items) combo.appendText(item);
		combo.setProperty('active', settings[name] as number);
		combo.connect('changed', () => {
			if (!this.updating) this.set(name, combo.getProperty<number>('active'));
		});
		this.combos.set(name, combo);
		return combo;
	}

	private color(name: DockSettingName, rgba: GdkRGBA): GtkColorButton {
		const button = new GtkColorButton({ visible: true, rgba, 'use-alpha': false });
		button.connect('color-set', () => {
			if (!this.updating) this.set(name, rgbaToString(button.getRgba()));
		});
		button.connect('choose-color', () => this.chooseColor(button));
		this.colors.set(name, button);
		return button;
	}

	// the GtkColorChooserDialog of gtk_color_button_clicked
	private chooseColor(button: GtkColorButton): void {
		const dialog = new GtkDialog({ title: 'Pick a Color', modal: true, visible: true });
		const entry = new GtkEntry({ visible: true, text: rgbaToString(button.getRgba()) });
		dialog.getContentArea().packStart(entry, false, true);
		dialog.addButton('Cancel', -6);
		dialog.addButton('Select', -5);
		dialog.connect('response', (_: unknown, response: number) => {
			const color = response === -5 ? rgbaParse(entry.getText()) : null;
			if (color) button.chooseRgba({ ...color, alpha: 1 });
			dialog.destroy();
		});
		this.presentChild(dialog);
	}

	// the dialog only reads the settings in popup (); later changes from
	// the worker keep the controls in step without echoing them back
	updateSettings(settings: DockSettingsState): void {
		this.updating = true;
		try {
			for (const [name, check] of this.checks) if (check.getActive() !== settings[name]) check.setActive(settings[name] === true);
			for (const [name, combo] of this.combos) if (combo.getProperty('active') !== settings[name]) combo.setProperty('active', settings[name] as number);
			for (const [name, button] of this.colors) {
				const rgba = settings[name] as GdkRGBA;
				if (rgbaToString(button.getRgba()) !== rgbaToString(rgba)) button.setRgba(rgba);
			}
			this.customIndicatorColors.setSensitive(!settings.indicatorColorFromTheme);
			this.iconSize.setSensitive(settings.forceIconSize);
		} finally {
			this.updating = false;
		}
	}
}
