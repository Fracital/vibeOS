// libxfce4ui 4.21.9, xfce-filename-input.c.
// Copyright (c) 2020 The Xfce Development Team
// SPDX-License-Identifier: LGPL-2.0-or-later
// Translation of XfceFilenameInput's checks, signals, undo and warning
// timer without a widget dependency, so worker tests and the view share it.
// file-utils.view.ts packs the GtkEntry and binds it through FilenameInputEntry.
import { GObject } from '../../vgtk/object.ts';

export interface FilenameCheck {
	valid: boolean;
	icon: '' | 'dialog-error';
	tooltip: string;
	whitespaceWarning: boolean;
}

// g_regex_new ("^\\s|\\s$", 0, 0, NULL): GRegex always compiles with
// PCRE2_UTF and PCRE2_UCP, where \s is tab, LF, VT, FF, CR and the Unicode
// separators (Zs, Zl, Zp). JavaScript's \s also matches U+FEFF.
const whitespaceRegex = /^[\t\n\v\f\r\p{Zs}\p{Zl}\p{Zp}]|[\t\n\v\f\r\p{Zs}\p{Zl}\p{Zp}]$/u;
// g_regex_new (G_DIR_SEPARATOR_S, 0, 0, NULL)
const dirSepRegex = /\//;

const tooLongMssg = 'Filename is too long';
const sepIllegalMssg = 'Directory separator illegal in filename';
const whitespaceMssg = 'Filenames should not start or end with a space';

// The branch selection of xfce_filename_input_entry_changed, kept as a pure
// function for callers that only need the verdict.
export function checkFilename(text: string, maxTextLength = -1): FilenameCheck {
	const textLength = Array.from(text).length;
	const matchWs = whitespaceRegex.test(text);
	const matchDs = dirSepRegex.test(text);
	if (textLength === 0) return { valid: false, icon: '', tooltip: '', whitespaceWarning: false };
	if (matchDs) return { valid: false, icon: 'dialog-error', tooltip: sepIllegalMssg, whitespaceWarning: false };
	if (maxTextLength !== -1 && textLength > maxTextLength) return { valid: false, icon: 'dialog-error', tooltip: tooLongMssg, whitespaceWarning: false };
	return { valid: true, icon: '', tooltip: '', whitespaceWarning: matchWs };
}

// The GtkEntry calls XfceFilenameInput makes, plus the tooltip of the
// XfceFilenameInput box itself (gtk_widget_set_tooltip_text on the box).
export interface FilenameInputEntry {
	getText(): string;
	setText(text: string): void;
	setIconFromIconName(position: 'secondary', iconName: string | null): void;
	addCssClass(name: string): void;
	removeCssClass(name: string): void;
	setActivatesDefault(value: boolean): void;
	connectChanged(callback: () => void): void;
	// key-press-event; return true for GDK_EVENT_STOP
	connectKeyPress(callback: (event: { keyval: string; control: boolean }) => boolean): void;
	setInputTooltipText(text: string | null): void;
}

export interface FilenameInputTimers {
	setTimeout(callback: () => void, ms: number): unknown;
	clearTimeout(id: unknown): void;
}

const defaultTimers: FilenameInputTimers = {
	setTimeout: (callback, ms) => setTimeout(callback, ms),
	clearTimeout: id => clearTimeout(id as ReturnType<typeof setTimeout>),
};

// xfce-filename-input.c XfceFilenameInput. Signals: text-valid, text-invalid.
export class XfceFilenameInput extends GObject {
	private maxTextLength = -1;
	private originalFilename: string | null = null;
	private whitespaceWarningTimerId: unknown = 0;

	// xfce-filename-input.c xfce_filename_input_init and
	// xfce_filename_input_set_property (both properties are construct-only)
	constructor(readonly entry: FilenameInputEntry, properties: { 'original-filename'?: string | null; 'max-text-length'?: number } = {}, private readonly timers: FilenameInputTimers = defaultTimers) {
		super();
		this.maxTextLength = -1;
		this.originalFilename = null;

		// allow reverting the filename with ctrl + z
		entry.connectKeyPress(event => this.entryUndo(event));

		// check the input text whenever it is changed
		entry.connectChanged(() => this.entryChanged());

		// GObject applies construct properties in class property order:
		// original-filename, then max-text-length.
		const filename = properties['original-filename'];
		if (filename != null) {
			this.originalFilename = filename;
			entry.setText(this.originalFilename);
		}
		if (properties['max-text-length'] !== undefined) this.maxTextLength = properties['max-text-length'];
	}

	// xfce-filename-input.c xfce_filename_input_finalize
	override dispose(): void {
		if (this.whitespaceWarningTimerId !== 0) this.timers.clearTimeout(this.whitespaceWarningTimerId);
		this.whitespaceWarningTimerId = 0;
		super.dispose();
	}

	// xfce-filename-input.c xfce_filename_input_get_text
	getText(): string {
		return this.entry.getText();
	}

	// xfce-filename-input.c xfce_filename_input_check
	check(): void {
		this.entryChanged();
	}

	// xfce-filename-input.c xfce_filename_input_get_entry
	getEntry(): FilenameInputEntry {
		return this.entry;
	}

	// xfce-filename-input.c xfce_filename_input_entry_changed
	private entryChanged(): void {
		let tooltipText: string | null = null;
		let iconName: string | null = null;
		let newTextValid = true;

		// cancel any pending whitespace warning
		if (this.whitespaceWarningTimerId !== 0) {
			this.timers.clearTimeout(this.whitespaceWarningTimerId);
			this.whitespaceWarningTimerId = 0;
		}

		const text = this.entry.getText();
		const textLength = Array.from(text).length;

		const matchWs = whitespaceRegex.test(text);
		const matchDs = dirSepRegex.test(text);

		if (textLength === 0) {
			iconName = null;
			tooltipText = null;
			newTextValid = false;
		} else if (matchDs) {
			tooltipText = sepIllegalMssg;
			iconName = 'dialog-error';
			newTextValid = false;
		} else if (this.maxTextLength !== -1 && textLength > this.maxTextLength) {
			tooltipText = tooLongMssg;
			iconName = 'dialog-error';
			newTextValid = false;
		} else if (matchWs) {
			// valid, but warn if the text stays unchanged for a second
			this.whitespaceWarningTimerId = this.timers.setTimeout(() => {
				this.whitespaceWarningTimerId = 0;
				this.whitespaceWarningTimer();
			}, 1000);
			iconName = null;
			tooltipText = null;
			newTextValid = true;
		}

		this.entry.setIconFromIconName('secondary', iconName);
		this.entry.setInputTooltipText(tooltipText);

		this.entry.removeCssClass('warning');
		if (newTextValid) this.entry.removeCssClass('error');
		else this.entry.addCssClass('error');

		this.entry.setActivatesDefault(newTextValid);
		if (newTextValid) this.emit('text-valid');
		else this.emit('text-invalid');
	}

	// xfce-filename-input.c xfce_filename_input_entry_undo
	private entryUndo(event: { keyval: string; control: boolean }): boolean {
		if (this.originalFilename === null) return false;
		if (event.control && event.keyval === 'z') {
			this.entry.setText(this.originalFilename);
			return true;
		}
		return false;
	}

	// xfce-filename-input.c xfce_filename_input_whitespace_warning_timer
	private whitespaceWarningTimer(): boolean {
		this.entry.setIconFromIconName('secondary', 'dialog-warning');
		this.entry.setInputTooltipText(whitespaceMssg);
		this.entry.addCssClass('warning');
		return false;
	}
}

// xfce-filename-input.c xfce_filename_input_sensitise_widget
export function sensitiseWidget(widget: { setSensitive(value: boolean): void }): void {
	widget.setSensitive(true);
}

// xfce-filename-input.c xfce_filename_input_desensitise_widget
export function desensitiseWidget(widget: { setSensitive(value: boolean): void }): void {
	widget.setSensitive(false);
}
