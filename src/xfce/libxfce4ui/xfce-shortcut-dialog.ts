// libxfce4ui 4.21.9 libxfce4kbd-private/xfce-shortcut-dialog.c: the texts
// of the XfceShortcutDialog, with no widgets so a worker or a node test can
// use them. LGPL-2.0-or-later. The dialog itself is
// xfce-shortcut-dialog.view.ts.

export interface ShortcutDialogTexts {
	title: string;
	// the first "%s" of "Press keyboard keys to trigger the %s '%s'."
	actionType: string;
	// gtk_window_set_icon_name
	iconName: string;
	explanation: string;
	// xfwm4 only: the Clear button (edit-clear-symbolic, GTK_RESPONSE_REJECT)
	clear: boolean;
	// shortcut_label markup before a key is pressed
	prompt: string;
}

// g_markup_escape_text
export function markupEscape(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '&apos;').replace(/"/g, '&quot;');
}

// xfce-shortcut-dialog.c xfce_shortcut_dialog_create_contents: the texts
// per provider
export function shortcutDialogTexts(provider: string, actionName: string): ShortcutDialogTexts {
	let title: string;
	let actionType: string;
	let iconName: string;
	if (provider === 'xfwm4') {
		title = 'Window Manager Action Shortcut';
		actionType = 'action';
		iconName = 'org.xfce.xfwm4';
	} else if (provider === 'commands') {
		title = 'Command Shortcut';
		actionType = 'command';
		iconName = 'org.xfce.settings.keyboard';
	} else {
		title = 'Shortcut';
		actionType = 'action';
		iconName = 'input-keyboard';
	}
	return {
		title,
		actionType,
		iconName,
		explanation: 'Press keyboard keys to trigger the ' + actionType + ' \'' + actionName + '\'.',
		clear: provider === 'xfwm4',
		// g_markup_printf_escaped ("<span size='x-large'><b>%s</b></span>", text)
		prompt: '<span size=\'x-large\'><b>' + markupEscape('Please press a key') + '</b></span>',
	};
}

// xfce-shortcut-dialog.c xfce_shortcut_dialog_key_pressed: the markup of
// each keycap label, one per '+' piece of the escaped
// gtk_accelerator_get_label text
export function shortcutKeycaps(label: string): string[] {
	return markupEscape(label).split('+').map(key => '<span size=\'large\'>' + key + '</span>');
}
