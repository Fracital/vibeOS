// xfce4-panel e801d6e2, panel/panel-dialogs.c and the dialogs of
// panel/panel-application.c and panel/main.c, view side. libxfce4ui's
// xfce_dialog_confirm, xfce_dialog_show_error and xfce_message_dialog_new
// become GtkMessageDialog, the about dialog is vgtk GtkAboutDialog. The
// worker sends 'core-dialog' and waits for the 'core-dialog-response' with
// the same request id.
import type { ProgramMessage } from '../../vgtk/index.ts';
import { GtkAboutDialog, GtkBox, GtkComboBoxText, GtkDialog, GtkLabel, GtkMessageDialog } from '../../vgtk/index.ts';
import type { AboutDialogModel, ChoosePanelRow } from './panel-dialogs.ts';

// gtk/gtkdialog.h
const GTK_RESPONSE_OK = -5;
const GTK_RESPONSE_CANCEL = -6;
const GTK_RESPONSE_CLOSE = -7;

// a stock label without its mnemonic marker
const label = (text: string) => text.replace(/_(.)/, '$1');

export type CoreDialogRequest =
	| { request: number; kind: 'error'; primary: string; message: string }
	| { request: number; kind: 'warning'; primary: string; message: string }
	| { request: number; kind: 'confirm'; iconName: string; stockLabel: string; text: string | null; primary: string }
	| { request: number; kind: 'remove-plugin'; title: string; primary: string; secondary: string }
	| { request: number; kind: 'choose-panel'; rows: ChoosePanelRow[] }
	| { request: number; kind: 'about'; model: AboutDialogModel };

interface CoreDialogContext {
	send(type: string, payload?: unknown): void;
	present(dialog: GtkDialog): void;
}

function messageDialog(type: string, primary: string, secondary: string | null, title: string): GtkMessageDialog {
	return new GtkMessageDialog({ title, 'message-type': type, buttons: 'none', text: primary, 'secondary-text': secondary ?? '', visible: true });
}

// panel_dialogs_show_about: gtk_about_dialog_new with the properties it
// sets, the email hook on "activate-link" and gtk_dialog_run, which makes it
// modal; the credits page links each author's address as the escaped mailto:
// uri the hook compares (mailto:tictactoe%40xfce.org)
function aboutDialog(model: AboutDialogModel, link: (uri: string) => void): GtkDialog {
	const dialog = new GtkAboutDialog({
		authors: model.authors, comments: model.comments, copyright: model.copyright, license: model.license,
		'program-name': model.programName, 'translator-credits': model.translatorCredits, version: model.version,
		website: model.website, 'logo-icon-name': model.logoIconName, 'logo-icon-url': model.logoIconUrl ?? null,
		modal: true, visible: true,
	});
	// panel_dialogs_show_about_email_hook runs in the worker, which shows its
	// own error for a uri it cannot open
	dialog.connect('activate-link', (_dialog, uri: string) => {
		link(uri);
		return true;
	});
	// gtk_dialog_run returns on a response, or when the hook hides the dialog
	// for Tic-Tac-Toe; gtk_widget_destroy follows either way
	dialog.connect('response', () => dialog.destroy());
	dialog.connect('hide', () => dialog.destroy());
	return dialog;
}

// one handler for the 'core-dialog' and 'core-dialog-close' messages; it
// returns false for other messages
export function createCoreDialogs(context: CoreDialogContext): { receive(message: ProgramMessage): boolean; dispose(): void } {
	const open = new Map<number, GtkDialog>();
	// set while the view itself goes away: its dialogs close unanswered, and
	// the worker shows them again on the next view instead of reading a "no"
	const state = { disposing: false };
	return {
		receive(message) {
			if (message.type === 'core-dialog-close') {
				const { request } = message.payload as unknown as { request: number };
				// gtk_widget_hide, which also ends a gtk_dialog_run
				open.get(request)?.hide();
				return true;
			}
			if (message.type !== 'core-dialog') return false;
			const request = message.payload as unknown as CoreDialogRequest;
			// a dialog still open for this request (shown again) stays
			if (open.has(request.request)) return true;
			const dialog = showCoreDialog(request, context, state);
			open.set(request.request, dialog);
			dialog.connect('destroy', () => open.delete(request.request));
			return true;
		},
		dispose() {
			state.disposing = true;
			for (const dialog of [...open.values()]) dialog.destroy();
			open.clear();
		},
	};
}

function showCoreDialog(request: CoreDialogRequest, context: CoreDialogContext, state: { disposing: boolean } = { disposing: false }): GtkDialog {
	let answered = false;
	const reply = (result: unknown) => {
		if (answered || state.disposing) return;
		answered = true;
		context.send('core-dialog-response', { request: request.request, result });
	};
	// a dialog destroyed without a response answers like Cancel, so the
	// worker's gtk_dialog_run never waits on a closed panel
	const cancelOnDestroy = (dialog: GtkDialog, result: unknown) => {
		dialog.connect('destroy', () => reply(result));
		context.present(dialog);
		return dialog;
	};
	switch (request.kind) {
		case 'error':
		case 'warning': {
			const dialog = messageDialog(request.kind, request.primary, request.message, request.kind === 'error' ? 'Error' : 'Warning');
			dialog.addButton('Close', GTK_RESPONSE_CLOSE);
			dialog.connect('response', () => { reply(true); dialog.destroy(); });
			return cancelOnDestroy(dialog, true);
		}
		case 'confirm': {
			const dialog = messageDialog('question', request.primary, request.text, '');
			dialog.addButton('Cancel', GTK_RESPONSE_CANCEL);
			dialog.addButton(label(request.stockLabel), GTK_RESPONSE_OK);
			dialog.setDefaultResponse(GTK_RESPONSE_OK);
			dialog.connect('response', (_, response) => { reply(response === GTK_RESPONSE_OK); dialog.destroy(); });
			return cancelOnDestroy(dialog, false);
		}
		case 'remove-plugin': {
			const dialog = messageDialog('question', request.primary, null, request.title);
			// panel_utils_gtk_dialog_find_label_by_text + gtk_label_set_use_markup
			dialog.setSecondaryMarkup(request.secondary);
			dialog.addButton('Remove', GTK_RESPONSE_OK);
			dialog.addButton('Quit', GTK_RESPONSE_CANCEL);
			dialog.setDefaultResponse(GTK_RESPONSE_CANCEL);
			dialog.setProperty('position', 'center');
			dialog.connect('response', (_, response) => { reply(response === GTK_RESPONSE_OK); dialog.destroy(); });
			return cancelOnDestroy(dialog, false);
		}
		case 'choose-panel': {
			const dialog = new GtkDialog({ title: 'Add New Item', visible: true, 'icon-name': 'list-add', position: 'center' });
			dialog.addButton('Cancel', GTK_RESPONSE_CANCEL);
			dialog.addButton('Add', GTK_RESPONSE_OK);
			dialog.setDefaultResponse(GTK_RESPONSE_OK);
			const vbox = new GtkBox({ orientation: 'vertical', spacing: 6, visible: true, 'border-width': 6 });
			dialog.getContentArea().packStart(vbox, false, false);
			vbox.packStart(new GtkLabel({ label: 'Please choose a panel for the new plugin:', visible: true }), false, false);
			const combo = new GtkComboBoxText({ visible: true });
			vbox.packStart(combo, false, false);
			for (const row of request.rows) combo.append(String(row.id), row.text);
			combo.connect('changed', () => context.send('core-dialog-changed', { request: request.request, active: Number(combo.getProperty('active')) }));
			combo.setProperty('active', 0);
			dialog.connect('response', (_, response) => {
				reply({ ok: response === GTK_RESPONSE_OK, active: Number(combo.getProperty('active')) });
				dialog.destroy();
			});
			return cancelOnDestroy(dialog, { ok: false, active: -1 });
		}
		case 'about': {
			const dialog = aboutDialog(request.model, uri => context.send('core-dialog-link', { request: request.request, uri }));
			return cancelOnDestroy(dialog, true);
		}
	}
}
