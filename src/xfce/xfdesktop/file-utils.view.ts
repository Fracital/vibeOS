// xfdesktop src/xfdesktop-file-utils.c, 37729c473382ac6bd406b5e0742d7558060e7d43.
// Copyright(c) 2006,2024 Brian Tarricone, <brian@tarricone.org>
// SPDX-License-Identifier: GPL-2.0-or-later
// View half of show_editable_file_create_dialog: the GtkDialog with its
// XfceFilenameInput. gtk_dialog_run becomes a promise; the worker half
// (prompt_for_template_file_name, prompt_for_new_folder_name) is file-utils.ts.
import { GtkBox, GtkDialog, GtkEntry, GtkImage, GtkLabel } from '../../vgtk/index.ts';
import { XfceFilenameInput, desensitiseWidget, sensitiseWidget, type FilenameInputEntry } from './filename-input.ts';

const GTK_RESPONSE_ACCEPT = -3;
const GTK_RESPONSE_CANCEL = -6;
// gtk_image_new_from_gicon (icon, GTK_ICON_SIZE_DIALOG)
const GTK_ICON_SIZE_DIALOG = 48;

export interface EditableFileCreateDialogHost {
	// show the dialog modal over the desktop window (gtk_dialog_run's show)
	mountDialog(dialog: GtkDialog): void;
	// gtk_widget_destroy: forget and unmount the dialog before it is destroyed
	releaseDialog(dialog: GtkDialog): void;
	// xfce_message_dialog (parent, ..., "dialog-error", ...)
	showError(error: { title: string; primary: string; secondary: string; icon?: string }): void;
}

// libxfce4ui XfceFilenameInput: a GtkBox around a GtkEntry. The tooltip is
// set on the box, the icon, CSS classes and activates-default on the entry.
export function createFilenameInputWidget(originalFilename: string | null, maxTextLength = -1): { box: GtkBox; entry: GtkEntry; input: XfceFilenameInput } {
	const box = new GtkBox({ orientation: 'horizontal' });
	const entry = new GtkEntry({ hexpand: true, valign: 'center' });
	box.packStart(entry, true, true, 0);
	const adapter: FilenameInputEntry = {
		getText: () => entry.getText(),
		setText: text => entry.setText(text),
		setIconFromIconName: (position, iconName) => entry.setIconFromIconName(position, iconName ?? ''),
		addCssClass: name => entry.addCssClass(name),
		removeCssClass: name => entry.removeCssClass(name),
		setActivatesDefault: value => entry.setProperty('activates-default', value),
		connectChanged: callback => { entry.connect('changed', () => callback()); },
		connectKeyPress: callback => {
			entry.input.addEventListener('keydown', event => {
				if (callback({ keyval: event.key, control: event.ctrlKey })) {
					event.preventDefault();
					event.stopPropagation();
				}
			});
		},
		setInputTooltipText: text => box.setProperty('tooltip-text', text ?? ''),
	};
	const input = new XfceFilenameInput(adapter, { 'original-filename': originalFilename, 'max-text-length': maxTextLength });
	box.connect('destroy', () => input.dispose());
	return { box, entry, input };
}

// g_utf8_pointer_to_offset (prefill, strrchr (prefill, '.')), as the
// UTF-16 index the DOM selection uses
function extensionOffset(prefill: string): { characters: number; index: number } | undefined {
	const index = prefill.lastIndexOf('.');
	if (index < 0) return undefined;
	return { characters: Array.from(prefill.slice(0, index)).length, index };
}

// g_filename_from_utf8 with a UTF-8 filename encoding fails only on text
// that is not valid UTF-8, which in JS is a lone surrogate.
function filenameFromUtf8(text: string): string | null {
	return /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text) ? null : text;
}

// xfdesktop-file-utils.c show_editable_file_create_dialog. icon is the
// themed icon already resolved by the worker (GIcon lookup needs the icon
// theme service). errorIcon is the resolved dialog-error icon.
export function showEditableFileCreateDialog(
	title: string, icon: string | undefined, prompt: string, prefill: string,
	host: EditableFileCreateDialogHost, errorPrimaryText: string, errorIcon?: string,
): Promise<string | null> {
	const dialog = new GtkDialog({ title, modal: true, 'destroy-with-parent': true });
	dialog.addButton('Cancel', GTK_RESPONSE_CANCEL);
	const accept = dialog.addButton('Create', GTK_RESPONSE_ACCEPT);
	dialog.setDefaultResponse(GTK_RESPONSE_ACCEPT);
	accept.setSensitive(false);
	dialog.setProperty('default-width', 300);

	const hbox = new GtkBox({ orientation: 'horizontal', spacing: 6 });
	hbox.setBorderWidth(6);
	dialog.getContentArea().add(hbox);

	const image = new GtkImage({ src: icon, 'pixel-size': GTK_ICON_SIZE_DIALOG });
	image.setProperty('margin-start', 6);
	image.setProperty('margin-end', 6);
	image.setProperty('margin-top', 6);
	image.setProperty('margin-bottom', 6);
	hbox.packStart(image, false, true, 0);

	const vbox = new GtkBox({ orientation: 'vertical', spacing: 3 });
	hbox.packStart(vbox, true, true, 0);

	const label = new GtkLabel({ label: prompt });
	label.setProperty('xalign', 0.0);
	vbox.packStart(label, false, false, 0);

	const filenameInput = createFilenameInputWidget(prefill);
	vbox.packStart(filenameInput.box, false, false, 0);
	filenameInput.input.connect('text-invalid', () => desensitiseWidget(accept));
	filenameInput.input.connect('text-valid', () => sensitiseWidget(accept));

	filenameInput.input.check();

	const filenameEntry = filenameInput.entry;

	hbox.showAll();

	return new Promise(resolve => {
		const destroy = () => {
			host.releaseDialog(dialog);
			dialog.destroy();
		};
		dialog.connect('response', (_dialog, response) => {
			// an insensitive Create button cannot respond in GTK; vgtk's
			// dialog.response() has no such check
			if (response === GTK_RESPONSE_ACCEPT && !accept.getProperty('sensitive')) return;
			if (response === GTK_RESPONSE_ACCEPT) {
				const text = filenameInput.input.getText();
				const filename = filenameFromUtf8(text);
				destroy();

				if (filename === null) {
					host.showError({
						title: 'Create File Error', primary: errorPrimaryText,
						secondary: 'Cannot convert filename "' + text + '" to the local encoding', icon: errorIcon,
					});
				}

				resolve(filename);
			} else {
				destroy();
				resolve(null);
			}
		});
		// gtk_dialog_run shows the dialog; focus and selection are applied
		// to the realized entry after the default button's focus on present.
		host.mountDialog(dialog);
		filenameEntry.grabFocus();
		// gtk_entry_grab_focus selects the whole text under the default
		// gtk-entry-select-on-focus; the DOM focus() does not
		filenameEntry.input.select();
		const ext = extensionOffset(prefill);
		if (ext !== undefined) {
			if (ext.characters >= 1) {
				filenameEntry.input.setSelectionRange(0, ext.index);
			}
		}
	});
}

// Compatibility for xfdesktop.view.ts promptName callers: accept-only callback.
export function promptName(title: string, prefill: string, onAccept: (value: string) => void, host: EditableFileCreateDialogHost, icon?: string, prompt = 'Enter the name:', errorPrimaryText = 'Could not create a new file', errorIcon?: string): void {
	void showEditableFileCreateDialog(title, icon, prompt, prefill, host, errorPrimaryText, errorIcon).then(value => {
		if (value !== null) onAccept(value);
	});
}
