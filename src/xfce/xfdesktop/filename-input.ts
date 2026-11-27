// libxfce4ui 4.21.9, xfce-filename-input.c.
// Copyright (c) 2020 The Xfce Development Team
// SPDX-License-Identifier: LGPL-2.0-or-later
// Translation of the filename state checks, separate from GTK painting.
export interface FilenameCheck {
	valid: boolean;
	icon: '' | 'dialog-error';
	tooltip: string;
	whitespaceWarning: boolean;
}

export function checkFilename(text: string, maxTextLength = -1): FilenameCheck {
	const length = Array.from(text).length;
	if (!length) return { valid: false, icon: '', tooltip: '', whitespaceWarning: false };
	if (text.includes('/')) return { valid: false, icon: 'dialog-error', tooltip: 'Directory separator illegal in filename', whitespaceWarning: false };
	if (maxTextLength !== -1 && length > maxTextLength) return { valid: false, icon: 'dialog-error', tooltip: 'Filename is too long', whitespaceWarning: false };
	return { valid: true, icon: '', tooltip: '', whitespaceWarning: /^\s|\s$/.test(text) };
}
