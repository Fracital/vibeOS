// xfce4-session f6e8535b, settings/xfce4-session-settings.ui, settings/xfae-window.c,
// settings/xfae-dialog.c, settings/session-editor.c.
// GPL-2.0-or-later.
import {
	GtkBox,
	GtkButton,
	GtkCellRendererToggle,
	GtkCheckButton,
	GtkComboBoxText,
	GtkDialog,
	GtkEntry,
	GtkFrame,
	GtkGrid,
	GtkLabel,
	GtkListStore,
	GtkMessageDialog,
	GtkNotebook,
	GtkScrolledWindow,
	GtkTreeView,
	GtkTreeViewColumn,
	type ViewContext,
	type ViewProgram,
} from '../../vgtk';
import {
	GENERAL_DEFAULTS,
	RUN_HOOK_LABELS,
	type AutostartItem,
	type GeneralSettingPath,
	type SavedSessionItem,
	type SessionClientItem,
	type SessionSettingsState,
} from './xfce4-session-settings';

const RESPONSE_CANCEL = -6;
const RESPONSE_OK = -5;
const RESPONSE_CLOSE = -7;
const RESPONSE_YES = -8;

export function createSessionSettingsView(context: ViewContext): ViewProgram {
	const dialog = new GtkDialog({ title: 'Session and Startup', visible: true, decorated: false });
	dialog.addCssClass('xfce4-session-settings-dialog');
	Object.assign(dialog.element.style, { width: '100%', height: '100%', minWidth: '0', minHeight: '0' });
	const css = dialog.element.ownerDocument.createElement('style');
	css.textContent = '.xfce4-session-settings-dialog .dialog-action-area{padding:6px 12px 12px 12px !important;gap:8px;box-sizing:border-box}'
		+ '.xfce4-session-settings-dialog .dialog-action-area>button{min-width:72px;flex:0 0 auto}';
	dialog.element.append(css);

	const contentArea = dialog.getContentArea();
	Object.assign(contentArea.element.style, { minWidth: '0', minHeight: '0' });
	const notebook = new GtkNotebook({
		visible: true,
		'margin-start': 6,
		'margin-end': 6,
		'margin-top': 6,
		'margin-bottom': 6,
	});
	Object.assign(notebook.element.style, { minWidth: '0', minHeight: '0' });
	contentArea.packStart(notebook, true, true, 0);
	dialog.addButton('Close', RESPONSE_CLOSE);
	dialog.connect('response', () => context.send('session-settings-close'));

	let applying = false;
	const children = new Map<GtkDialog, () => void>();
	const mount = (child: GtkDialog): (() => void) => {
		const unmount = context.mountTransient?.(child);
		if (!unmount) context.root.append(child.element);
		let closed = false;
		const release = () => {
			if (closed) return;
			closed = true;
			children.delete(child);
			unmount?.();
			child.destroy();
		};
		children.set(child, release);
		child.present();
		return release;
	};

	const showMessage = (
		text: string,
		secondary: string,
		messageType: 'info' | 'warning' | 'question' | 'error',
		buttons: 'close' | 'yes-no',
		done?: (accepted: boolean) => void,
	): void => {
		const child = new GtkMessageDialog({
			modal: true,
			'message-type': messageType,
			text,
			'secondary-text': secondary,
			buttons,
			visible: true,
		});
		let release = () => {};
		child.connect('response', (_, r) => {
			release();
			done?.(r === RESPONSE_YES || r === RESPONSE_OK);
		});
		release = mount(child);
	};

	const makePage = (spacing = 12): GtkBox => {
		const b = new GtkBox({
			orientation: 'vertical',
			spacing,
			visible: true,
			'margin-start': 12,
			'margin-end': 12,
			'margin-top': 12,
			'margin-bottom': 12,
		});
		Object.assign(b.element.style, { minWidth: '0', minHeight: '0', overflowY: 'auto', overflowX: 'hidden' });
		return b;
	};

	const makeSection = (parent: GtkBox, title: string): GtkBox => {
		const lbl = new GtkLabel({ label: title, visible: true, xalign: 0 });
		lbl.element.style.fontWeight = '700';
		const frame = new GtkFrame({ 'label-widget': lbl, 'shadow-type': 'none', visible: true });
		const box = new GtkBox({
			orientation: 'vertical',
			spacing: 6,
			visible: true,
			'margin-start': 12,
			'margin-top': 6,
		});
		frame.add(box);
		parent.packStart(frame, false, true, 0);
		return box;
	};

	// --- Tab 1: General ---
	const generalPage = makePage(12);
	notebook.appendPage(generalPage, 'General');

	const generalChecks = new Map<GeneralSettingPath, GtkCheckButton>();
	const addGeneralCheck = (parent: GtkBox, path: GeneralSettingPath, label: string, tooltip?: string): void => {
		const check = new GtkCheckButton({
			label,
			active: GENERAL_DEFAULTS[path],
			visible: true,
			...(tooltip ? { 'tooltip-text': tooltip } : {}),
		});
		check.connect('toggled', () => {
			if (!applying) context.send('session-settings-set-general', { path, value: check.getActive() });
		});
		parent.packStart(check, false, true, 0);
		generalChecks.set(path, check);
	};

	addGeneralCheck(
		makeSection(generalPage, 'Session Chooser'),
		'/chooser/AlwaysDisplay',
		'Display chooser on login',
		'Display the session chooser every time Xfce starts',
	);
	const logoutSection = makeSection(generalPage, 'Logout Settings');
	addGeneralCheck(
		logoutSection,
		'/general/SaveOnExit',
		'Automatically save session on logout',
		'Always save the session when logging out',
	);
	addGeneralCheck(
		logoutSection,
		'/general/PromptOnLogout',
		'Prompt on logout',
		'Prompt for confirmation when logging out',
	);
	addGeneralCheck(
		makeSection(generalPage, 'Shutdown'),
		'/shutdown/LockScreen',
		'Lock screen before sleep',
	);

	// --- Tab 2: Application Autostart ---
	const autostartPage = makePage(6);
	notebook.appendPage(autostartPage, 'Application Autostart');

	let autostartItems: AutostartItem[] = [];
	// Columns: 0=filename, 1=enabled, 2=program label, 3=trigger label, 4=tooltip
	const autostartModel = new GtkListStore(['string', 'boolean', 'string', 'string', 'string']);
	const autostartTree = new GtkTreeView({
		model: autostartModel,
		visible: true,
		'headers-visible': true,
		'tooltip-column': 4,
	});
	const toggleRenderer = new GtkCellRendererToggle({ activatable: true });
	toggleRenderer.connect('toggled', (_renderer, pathStr) => {
		if (applying) return;
		const index = Number.parseInt(String(pathStr), 10);
		const item = autostartItems[index];
		if (!item) return;
		context.send('session-settings-autostart-toggle', { filename: item.filename, enabled: !item.enabled });
	});
	autostartTree.appendColumn(new GtkTreeViewColumn({
		title: '',
		textColumn: -1,
		toggleColumn: 1,
		toggleRenderer,
	}));
	autostartTree.appendColumn(new GtkTreeViewColumn({
		title: 'Program',
		textColumn: 2,
		expand: true,
	}));
	autostartTree.appendColumn(new GtkTreeViewColumn({
		title: 'Trigger',
		textColumn: 3,
	}));

	const autostartScroll = new GtkScrolledWindow({
		visible: true,
		'hscrollbar-policy': 'automatic',
		'vscrollbar-policy': 'automatic',
	});
	autostartScroll.add(autostartTree);
	autostartPage.packStart(autostartScroll, true, true, 0);

	const autostartButtons = new GtkBox({ orientation: 'horizontal', spacing: 6, visible: true });
	const addBtn = new GtkButton({ label: 'Add', visible: true });
	const editBtn = new GtkButton({ label: 'Edit', visible: true, sensitive: false });
	const removeBtn = new GtkButton({ label: 'Remove', visible: true, sensitive: false });
	for (const btn of [addBtn, editBtn, removeBtn]) autostartButtons.packStart(btn, false, true, 0);
	autostartPage.packStart(autostartButtons, false, true, 0);

	const selectedAutostart = (): AutostartItem | undefined => {
		const path = autostartTree.getSelectedPaths()[0];
		if (!path) return undefined;
		const iter = autostartModel.getIter(path);
		if (!iter) return undefined;
		const filename = autostartModel.get<string>(iter, 0);
		return autostartItems.find(item => item.filename === filename);
	};

	const updateAutostartSensitivity = (): void => {
		const hasSel = selectedAutostart() !== undefined;
		editBtn.setSensitive(hasSel);
		removeBtn.setSensitive(hasSel);
	};
	autostartTree.connect('selection-changed', updateAutostartSensitivity);

	const openAutostartEditor = (existing?: AutostartItem): void => {
		const editor = new GtkDialog({
			title: existing ? 'Edit application' : 'Add application',
			modal: true,
			visible: true,
			resizable: false,
			'default-width': 380,
		});
		editor.getActionArea().element.style.padding = '6px 12px 12px 12px';
		const grid = new GtkGrid({
			visible: true,
			'row-spacing': 6,
			'column-spacing': 12,
			'margin-start': 12,
			'margin-end': 12,
			'margin-top': 12,
			'margin-bottom': 12,
		});
		const nameEntry = new GtkEntry({ visible: true, hexpand: true, text: existing?.name ?? '' });
		const descEntry = new GtkEntry({ visible: true, hexpand: true, text: existing?.comment ?? '' });
		const cmdEntry = new GtkEntry({ visible: true, hexpand: true, text: existing?.command ?? '' });
		const triggerCombo = new GtkComboBoxText({ visible: true, hexpand: true });
		for (const label of RUN_HOOK_LABELS) triggerCombo.appendText(label);
		triggerCombo.setProperty('active', existing?.runHook ?? 0);

		grid.attach(new GtkLabel({ label: 'Name:', visible: true, xalign: 0 }), 0, 0);
		grid.attach(nameEntry, 1, 0);
		grid.attach(new GtkLabel({ label: 'Description:', visible: true, xalign: 0 }), 0, 1);
		grid.attach(descEntry, 1, 1);
		grid.attach(new GtkLabel({ label: 'Command:', visible: true, xalign: 0 }), 0, 2);
		grid.attach(cmdEntry, 1, 2);
		grid.attach(new GtkLabel({ label: 'Trigger:', visible: true, xalign: 0 }), 0, 3);
		grid.attach(triggerCombo, 1, 3);

		editor.getContentArea().packStart(grid, true, true, 0);
		editor.addButton('Cancel', RESPONSE_CANCEL);
		const okBtn = editor.addButton('OK', RESPONSE_OK);
		editor.setDefaultResponse(RESPONSE_OK);

		const syncOk = () => {
			okBtn.setSensitive(Boolean(nameEntry.getText().trim() && cmdEntry.getText().trim()));
		};
		syncOk();
		nameEntry.connect('changed', syncOk);
		cmdEntry.connect('changed', syncOk);

		let release = () => {};
		editor.connect('response', (_, response) => {
			if (response === RESPONSE_OK) {
				const payload = {
					name: nameEntry.getText().trim(),
					comment: descEntry.getText().trim(),
					command: cmdEntry.getText().trim(),
					runHook: Math.max(0, Number(triggerCombo.getProperty<number>('active') ?? 0)),
				};
				if (existing) {
					context.send('session-settings-autostart-edit', { filename: existing.filename, ...payload });
				} else {
					context.send('session-settings-autostart-add', payload);
				}
			}
			release();
		});
		release = mount(editor);
		nameEntry.grabFocus();
	};

	addBtn.connect('clicked', () => openAutostartEditor());
	editBtn.connect('clicked', () => {
		const item = selectedAutostart();
		if (item) openAutostartEditor(item);
	});
	removeBtn.connect('clicked', () => {
		const item = selectedAutostart();
		if (!item) return;
		context.send('session-settings-autostart-remove', { filename: item.filename });
	});

	// --- Tab 3: Current Session ---
	const currentPage = makePage(6);
	notebook.appendPage(currentPage, 'Current Session');

	const currentTop = new GtkBox({ orientation: 'horizontal', spacing: 12, visible: true });
	const activeSessionLabel = new GtkLabel({
		label: 'Currently active session: Default',
		visible: true,
		xalign: 0,
		hexpand: true,
		ellipsize: 'end',
	});
	const saveSessionBtn = new GtkButton({ label: 'Save Session', visible: true });
	const refreshClientsBtn = new GtkButton({ label: 'Refresh', visible: true });
	currentTop.packStart(activeSessionLabel, true, true, 0);
	currentTop.packStart(refreshClientsBtn, false, false, 0);
	currentTop.packStart(saveSessionBtn, false, false, 0);
	currentPage.packStart(currentTop, false, true, 0);

	currentPage.packStart(
		new GtkLabel({
			label: 'These applications are a part of the currently-running session, and can be saved when you log out.',
			wrap: true,
			visible: true,
			xalign: 0,
		}),
		false,
		true,
		0,
	);

	let clientItems: SessionClientItem[] = [];
	// Columns: 0=id, 1=program, 2=pid, 3=priority, 4=restart style, 5=command tooltip
	const clientsModel = new GtkListStore(['string', 'string', 'string', 'string', 'string', 'string']);
	const clientsTree = new GtkTreeView({
		model: clientsModel,
		visible: true,
		'headers-visible': true,
		'tooltip-column': 5,
	});
	clientsTree.appendColumn(new GtkTreeViewColumn({ title: 'Program', textColumn: 1, expand: true }));
	clientsTree.appendColumn(new GtkTreeViewColumn({ title: 'PID', textColumn: 2 }));
	clientsTree.appendColumn(new GtkTreeViewColumn({ title: 'Priority', textColumn: 3 }));
	clientsTree.appendColumn(new GtkTreeViewColumn({ title: 'Restart Style', textColumn: 4 }));

	const clientsScroll = new GtkScrolledWindow({
		visible: true,
		'hscrollbar-policy': 'automatic',
		'vscrollbar-policy': 'automatic',
	});
	clientsScroll.add(clientsTree);
	currentPage.packStart(clientsScroll, true, true, 0);

	const clientsButtons = new GtkBox({ orientation: 'horizontal', spacing: 6, visible: true });
	const quitClientBtn = new GtkButton({ label: 'Quit Program', visible: true, sensitive: false });
	clientsButtons.packEnd(quitClientBtn, false, true, 0);
	currentPage.packStart(clientsButtons, false, true, 0);

	const selectedClient = (): SessionClientItem | undefined => {
		const path = clientsTree.getSelectedPaths()[0];
		if (!path) return undefined;
		const iter = clientsModel.getIter(path);
		if (!iter) return undefined;
		const id = clientsModel.get<string>(iter, 0);
		return clientItems.find(client => client.id === id);
	};

	const updateClientSensitivity = (): void => {
		quitClientBtn.setSensitive(selectedClient() !== undefined);
	};
	clientsTree.connect('selection-changed', updateClientSensitivity);

	refreshClientsBtn.connect('clicked', () => context.send('session-settings-refresh-clients'));
	saveSessionBtn.connect('clicked', () => context.send('session-settings-save-session'));
	quitClientBtn.connect('clicked', () => {
		const client = selectedClient();
		if (!client) return;
		showMessage(
			`Are you sure you want to terminate "${client.name}"?`,
			'The application will lose any unsaved state and will not be restarted in your next session.',
			'question',
			'yes-no',
			accepted => {
				if (accepted) {
					context.send('session-settings-quit-client', {
						id: client.id,
						objectPath: client.objectPath,
						pid: client.pid,
					});
				}
			},
		);
	});

	// --- Tab 4: Saved Sessions ---
	const savedPage = makePage(6);
	notebook.appendPage(savedPage, 'Saved Sessions');

	const savedSummaryLabel = new GtkLabel({
		label: 'No saved sessions found.',
		wrap: true,
		visible: true,
		xalign: 0,
	});
	savedPage.packStart(savedSummaryLabel, false, true, 0);

	let savedItems: SavedSessionItem[] = [];
	// Columns: 0=file, 1=name, 2=last accessed
	const savedModel = new GtkListStore(['string', 'string', 'string']);
	const savedTree = new GtkTreeView({
		model: savedModel,
		visible: true,
		'headers-visible': true,
	});
	savedTree.appendColumn(new GtkTreeViewColumn({ title: 'Session', textColumn: 1, expand: true }));
	savedTree.appendColumn(new GtkTreeViewColumn({ title: 'Last Accessed', textColumn: 2 }));

	const savedScroll = new GtkScrolledWindow({
		visible: true,
		'hscrollbar-policy': 'automatic',
		'vscrollbar-policy': 'automatic',
	});
	savedScroll.add(savedTree);
	savedPage.packStart(savedScroll, true, true, 0);

	const savedButtons = new GtkBox({ orientation: 'horizontal', spacing: 6, visible: true });
	const deleteSavedBtn = new GtkButton({ label: 'Remove', visible: true, sensitive: false });
	const clearSavedBtn = new GtkButton({ label: 'Clear Saved Sessions', visible: true, sensitive: false });
	savedButtons.packStart(deleteSavedBtn, false, true, 0);
	savedButtons.packEnd(clearSavedBtn, false, true, 0);
	savedPage.packStart(savedButtons, false, true, 0);

	const selectedSaved = (): SavedSessionItem | undefined => {
		const path = savedTree.getSelectedPaths()[0];
		if (!path) return undefined;
		const iter = savedModel.getIter(path);
		if (!iter) return undefined;
		const file = savedModel.get<string>(iter, 0);
		const name = savedModel.get<string>(iter, 1);
		return savedItems.find(item => item.file === file && item.name === name);
	};

	const updateSavedSensitivity = (): void => {
		deleteSavedBtn.setSensitive(selectedSaved() !== undefined);
		clearSavedBtn.setSensitive(savedItems.length > 0);
	};
	savedTree.connect('selection-changed', updateSavedSensitivity);

	deleteSavedBtn.connect('clicked', () => {
		const item = selectedSaved();
		if (!item) return;
		context.send('session-settings-delete-saved', { file: item.file, name: item.name });
	});
	clearSavedBtn.connect('clicked', () => {
		showMessage(
			'Are you sure you want to empty the session cache?',
			'The saved states of your applications will not be restored during your next login.',
			'question',
			'yes-no',
			accepted => {
				if (accepted) context.send('session-settings-clear-saved');
			},
		);
	});

	const applyState = (state: SessionSettingsState): void => {
		applying = true;
		try {
			for (const [path, check] of generalChecks) {
				check.setActive(Boolean(state.general[path]));
			}
			activeSessionLabel.setLabel(`Currently active session: ${state.activeSession}`);

			const selectedAutoFile = selectedAutostart()?.filename;
			autostartItems = state.autostart;
			autostartModel.clear();
			for (const item of autostartItems) {
				const programLabel = item.comment ? `${item.name} (${item.comment})` : item.name;
				const triggerLabel = RUN_HOOK_LABELS[item.runHook] ?? RUN_HOOK_LABELS[0];
				const tooltip = item.command ? `${item.name}: ${item.command}` : item.name;
				const iter = autostartModel.append([item.filename, item.enabled, programLabel, triggerLabel, tooltip]);
				if (selectedAutoFile && item.filename === selectedAutoFile) {
					autostartTree.selectPath(autostartModel.getPath(iter));
				}
			}
			updateAutostartSensitivity();

			const selectedClientId = selectedClient()?.id;
			clientItems = state.clients;
			clientsModel.clear();
			for (const client of clientItems) {
				const iter = clientsModel.append([
					client.id,
					client.name,
					client.pid > 0 ? String(client.pid) : '',
					String(client.priority),
					client.restartStyle,
					client.command,
				]);
				if (selectedClientId && client.id === selectedClientId) {
					clientsTree.selectPath(clientsModel.getPath(iter));
				}
			}
			updateClientSensitivity();

			const selectedSavedKey = selectedSaved();
			savedItems = state.savedSessions;
			savedModel.clear();
			savedSummaryLabel.setLabel(
				savedItems.length > 0
					? `${savedItems.length} saved session${savedItems.length === 1 ? '' : 's'} in cache.`
					: 'No saved sessions found.',
			);
			for (const item of savedItems) {
				const iter = savedModel.append([item.file, item.name, item.accessed]);
				if (selectedSavedKey && item.file === selectedSavedKey.file && item.name === selectedSavedKey.name) {
					savedTree.selectPath(savedModel.getPath(iter));
				}
			}
			updateSavedSensitivity();
		} finally {
			applying = false;
		}
	};

	context.root.append(dialog.element);
	dialog.show();

	return {
		receive(message) {
			if (message.type === 'session-settings-state') {
				applyState(message.payload as unknown as SessionSettingsState);
			} else if (message.type === 'session-settings-error') {
				showMessage('Session Settings Error', String(message.payload), 'error', 'close');
			}
		},
		dispose() {
			for (const release of [...children.values()]) release();
			children.clear();
			autostartModel.dispose();
			clientsModel.dispose();
			savedModel.dispose();
			dialog.destroy();
		},
	};
}
