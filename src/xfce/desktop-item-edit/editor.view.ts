// libxfce4ui 4.21.9, xfce-desktop-item-edit/xfce-die-editor.c and main.c,
// LGPL-2.0-or-later. Copyright (c) 2006 Benedikt Meurer <benny@xfce.org>.
// vgtk dialog view for creating and editing .desktop / .directory files.
import { GtkBox, GtkButton, GtkCheckButton, GtkEntry, GtkGrid, GtkImage, GtkLabel } from '../../vgtk';
import type { ViewContext, ViewProgram, ProgramMessage } from '../../vgtk';
import { isComplete, type DesktopItemData } from './cli';

export interface EditorInitPayload {
	createNew: boolean;
	data: DesktopItemData;
	iconUrl: string;
	buttonIcons: Record<string, string>;
}

const editorCss = `
.xfce-die-dialog {
	background-color: var(--vgtk-color-theme_bg_color, var(--gtk-bg, #383c4a));
	color: var(--vgtk-color-theme_fg_color, var(--gtk-fg, #d3dae3));
	box-sizing: border-box;
	height: 100%;
	padding: 0;
	overflow: hidden;
}
.xfce-die-dialog .xfce-die-grid:not([hidden]) {
	padding: 12px;
	display: grid !important;
	grid-template-columns: max-content minmax(0, 1fr);
	column-gap: 12px;
	row-gap: 6px;
	align-items: center;
	box-sizing: border-box;
}
.xfce-die-dialog .xfce-die-label {
	color: var(--vgtk-color-theme_fg_color, var(--gtk-fg, #d3dae3));
	text-align: right;
	white-space: nowrap;
}
.xfce-die-dialog .xfce-die-icon-row:not([hidden]) {
	display: flex !important;
	flex-direction: row !important;
	align-items: center !important;
	gap: 8px;
}
.xfce-die-dialog .xfce-die-icon-preview:not([hidden]) {
	min-width: 56px;
	min-height: 56px;
	padding: 4px;
	display: inline-flex !important;
	align-items: center;
	justify-content: center;
	box-sizing: border-box;
	flex: 0 0 auto;
}
.xfce-die-dialog .xfce-die-icon-preview img:not([hidden]) {
	width: 48px !important;
	height: 48px !important;
	object-fit: contain;
	display: block;
}
.xfce-die-dialog .xfce-die-error {
	padding: 4px 12px;
	color: #f48771;
	font-size: 0.92em;
}
.xfce-die-dialog .xfce-die-actions:not([hidden]) {
	padding: 6px 12px 10px 12px;
	display: flex !important;
	flex-direction: row !important;
	justify-content: flex-end;
	align-items: center;
	gap: 6px;
	box-sizing: border-box;
}
.xfce-die-dialog .xfce-die-actions button {
	min-height: 28px;
	min-width: 78px;
	padding: 4px 12px;
	box-sizing: border-box;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	gap: 6px;
}
.xfce-die-dialog .xfce-die-actions button img {
	width: 16px !important;
	height: 16px !important;
	flex: 0 0 16px;
}
`;

function ensureEditorStyle(doc: Document | null): void {
	const head = doc?.head;
	if (!head || typeof head.querySelector !== 'function') return;
	if (head.querySelector('style[data-xfce-die-css]')) return;
	const style = doc.createElement('style');
	style.setAttribute('data-xfce-die-css', '');
	style.textContent = editorCss;
	head.append(style);
}

export function createView(context: ViewContext): ViewProgram {
	const main = new GtkBox({ orientation: 'vertical', spacing: 0, visible: true, vexpand: true, hexpand: true });
	main.addCssClass('xfce-die-dialog');
	ensureEditorStyle(main.element.ownerDocument);

	const grid = new GtkGrid({ 'column-spacing': 12, 'row-spacing': 6, visible: true, hexpand: true });
	grid.addCssClass('xfce-die-grid');

	let state: DesktopItemData = {
		type: 'Application',
		name: '',
		comment: '',
		command: '',
		url: '',
		workingDirectory: '',
		icon: '',
		startupNotify: false,
		terminal: false,
	};
	let createNew = true;
	let iconRequestId = 0;

	const makeLabel = (text: string) => {
		const label = new GtkLabel({ label: text, xalign: 1, yalign: 0.5, visible: true });
		label.addCssClass('xfce-die-label');
		return label;
	};

	const nameLabel = makeLabel('Name:');
	const nameEntry = new GtkEntry({ hexpand: true, visible: true });

	const commentLabel = makeLabel('Comment:');
	const commentEntry = new GtkEntry({ hexpand: true, visible: true });

	const commandLabel = makeLabel('Command:');
	const commandEntry = new GtkEntry({ hexpand: true, visible: true });

	const urlLabel = makeLabel('URL:');
	const urlEntry = new GtkEntry({ hexpand: true, visible: false });

	const pathLabel = makeLabel('Working Directory:');
	const pathEntry = new GtkEntry({ hexpand: true, visible: true });

	const iconLabel = makeLabel('Icon:');
	const iconRow = new GtkBox({ orientation: 'horizontal', spacing: 8, visible: true, hexpand: true });
	iconRow.addCssClass('xfce-die-icon-row');
	const iconPreviewButton = new GtkButton({ visible: true });
	iconPreviewButton.addCssClass('xfce-die-icon-preview');
	const iconPreviewImage = new GtkImage({ 'pixel-size': 48, visible: false, halign: 'center', valign: 'center' });
	const iconEmptyLabel = new GtkLabel({ label: 'No icon', visible: true });
	const iconButtonContent = new GtkBox({ orientation: 'horizontal', visible: true, halign: 'center', valign: 'center' });
	iconButtonContent.packStart(iconPreviewImage, false, false);
	iconButtonContent.packStart(iconEmptyLabel, false, false);
	iconPreviewButton.add(iconButtonContent);
	const iconEntry = new GtkEntry({ hexpand: true, visible: true, 'placeholder-text': 'Icon name or path' });
	iconRow.packStart(iconPreviewButton, false, false);
	iconRow.packStart(iconEntry, true, true);

	const optionsLabel = makeLabel('Options:');
	const snotifyCheck = new GtkCheckButton({ label: 'Use startup notification', visible: true, hexpand: true });
	snotifyCheck.setTooltipText('Select this option to enable startup notification when the command is run from the file manager or the menu. Not every application supports startup notification.');
	const terminalCheck = new GtkCheckButton({ label: 'Run in terminal', visible: true, hexpand: true });
	terminalCheck.setTooltipText('Select this option to run the command in a terminal window.');

	grid.attach(nameLabel, 0, 0, 1, 1);
	grid.attach(nameEntry, 1, 0, 1, 1);
	grid.attach(commentLabel, 0, 1, 1, 1);
	grid.attach(commentEntry, 1, 1, 1, 1);
	grid.attach(commandLabel, 0, 2, 1, 1);
	grid.attach(commandEntry, 1, 2, 1, 1);
	grid.attach(urlLabel, 0, 3, 1, 1);
	grid.attach(urlEntry, 1, 3, 1, 1);
	grid.attach(pathLabel, 0, 4, 1, 1);
	grid.attach(pathEntry, 1, 4, 1, 1);
	grid.attach(iconLabel, 0, 5, 1, 1);
	grid.attach(iconRow, 1, 5, 1, 1);
	grid.attach(optionsLabel, 0, 6, 1, 1);
	grid.attach(snotifyCheck, 1, 6, 1, 1);
	grid.attach(terminalCheck, 1, 7, 1, 1);

	main.packStart(grid, true, true);

	const errorLabel = new GtkLabel({ label: '', xalign: 0, wrap: true, visible: false });
	errorLabel.addCssClass('xfce-die-error');
	main.packStart(errorLabel, false, false);

	const actions = new GtkBox({ orientation: 'horizontal', spacing: 6, visible: true });
	actions.addCssClass('xfce-die-actions');

	const cancelBtn = new GtkButton({ label: 'Cancel', visible: true });
	cancelBtn.addCssClass('text-button');

	const saveIcon = new GtkImage({ 'icon-name': 'document-new', 'pixel-size': 16, visible: true, halign: 'center', valign: 'center' });
	const saveLabel = new GtkLabel({ label: 'Create', visible: true });
	const saveContent = new GtkBox({ orientation: 'horizontal', spacing: 6, visible: true, halign: 'center', valign: 'center' });
	saveContent.packStart(saveIcon, false, false);
	saveContent.packStart(saveLabel, false, false);
	const saveBtn = new GtkButton({ visible: true, sensitive: false });
	saveBtn.add(saveContent);
	saveBtn.addCssClass('image-button');
	saveBtn.addCssClass('text-button');
	saveBtn.addCssClass('suggested-action');

	actions.packStart(cancelBtn, false, false);
	actions.packStart(saveBtn, false, false);
	main.packEnd(actions, false, false);

	const setRowVisible = (widget: { setProperty(k: string, v: unknown): void }, show: boolean) => {
		widget.setProperty('visible', show);
	};

	const updateVisibility = () => {
		const isApp = state.type === 'Application';
		const isLink = state.type === 'Link';
		setRowVisible(commandLabel, isApp);
		setRowVisible(commandEntry, isApp);
		setRowVisible(urlLabel, isLink);
		setRowVisible(urlEntry, isLink);
		setRowVisible(pathLabel, isApp);
		setRowVisible(pathEntry, isApp);
		setRowVisible(optionsLabel, isApp);
		setRowVisible(snotifyCheck, isApp);
		setRowVisible(terminalCheck, isApp);
	};

	const setIconPreview = (url: string) => {
		if (url) {
			iconPreviewImage.setFromFile(url);
			iconPreviewImage.setProperty('visible', true);
			iconEmptyLabel.setProperty('visible', false);
		} else {
			iconPreviewImage.setFromFile('');
			iconPreviewImage.setProperty('visible', false);
			iconEmptyLabel.setProperty('visible', true);
		}
	};

	const readState = (): DesktopItemData => ({
		type: state.type,
		name: nameEntry.getText(),
		comment: commentEntry.getText(),
		command: commandEntry.getText(),
		url: urlEntry.getText(),
		workingDirectory: pathEntry.getText(),
		icon: iconEntry.getText(),
		startupNotify: snotifyCheck.getActive(),
		terminal: terminalCheck.getActive(),
	});

	const updateComplete = () => {
		const current = readState();
		saveBtn.setSensitive(isComplete(current));
	};

	const submit = () => {
		const current = readState();
		if (!isComplete(current)) return;
		errorLabel.setProperty('visible', false);
		context.send('save', current as unknown as Record<string, unknown>);
	};

	const cancel = () => {
		context.send('cancel');
	};

	let iconLookupTimer: ReturnType<typeof setTimeout> | undefined;
	const scheduleIconLookup = (iconName: string) => {
		if (iconLookupTimer !== undefined) clearTimeout(iconLookupTimer);
		const trimmed = iconName.trim();
		if (!trimmed) {
			setIconPreview('');
			return;
		}
		iconLookupTimer = setTimeout(() => {
			const id = ++iconRequestId;
			context.send('icon-lookup', { id, icon: trimmed });
		}, 120);
	};

	for (const entry of [nameEntry, commentEntry, commandEntry, urlEntry, pathEntry, iconEntry]) {
		entry.connect('changed', () => {
			updateComplete();
			if (entry === iconEntry) scheduleIconLookup(iconEntry.getText());
		});
		entry.connect('activate', () => submit());
	}

	iconPreviewButton.connect('clicked', () => {
		const openChooser = (globalThis as Record<string, unknown>).__vibeosOpenIconChooser as
			| ((initialIcon?: string) => Promise<string | null>)
			| undefined;
		if (!openChooser) {
			iconEntry.input.focus();
			iconEntry.input.select();
			return;
		}
		void openChooser(iconEntry.getText().trim()).then(chosen => {
			if (chosen !== null) {
				iconEntry.setText(chosen);
				scheduleIconLookup(chosen);
				updateComplete();
			}
		});
	});

	cancelBtn.connect('clicked', () => cancel());
	saveBtn.connect('clicked', () => submit());

	const root = context.root;
	root.tabIndex = -1;
	root.addEventListener('keydown', event => {
		if (event.defaultPrevented) return;
		if (event.key === 'Escape' && !event.altKey && !event.ctrlKey && !event.shiftKey && !event.metaKey) {
			event.preventDefault();
			event.stopPropagation();
			cancel();
		}
	});

	root.append(main.element);
	main.showAll();
	updateVisibility();
	setIconPreview('');
	context.send('ready');

	return {
		receive(message: ProgramMessage) {
			if (message.type === 'init' && message.payload && typeof message.payload === 'object') {
				const init = message.payload as unknown as EditorInitPayload;
				createNew = init.createNew;
				state = { ...init.data };
				nameEntry.setText(state.name);
				commentEntry.setText(state.comment);
				commandEntry.setText(state.command);
				urlEntry.setText(state.url);
				pathEntry.setText(state.workingDirectory);
				iconEntry.setText(state.icon);
				snotifyCheck.setActive(state.startupNotify);
				terminalCheck.setActive(state.terminal);
				saveLabel.setLabel(createNew ? 'Create' : 'Save');
				const saveIconName = createNew ? 'document-new' : 'document-save';
				saveIcon.setProperty('icon-name', saveIconName);
				if (init.buttonIcons[saveIconName]) saveIcon.setFromFile(init.buttonIcons[saveIconName]);
				updateVisibility();
				setIconPreview(init.iconUrl);
				updateComplete();
				requestAnimationFrame(() => {
					if (!root.isConnected) return;
					if (!state.name) nameEntry.input.focus();
					else if (state.type === 'Application' && !state.command) commandEntry.input.focus();
					else if (state.type === 'Link' && !state.url) urlEntry.input.focus();
					else nameEntry.input.focus();
				});
				return;
			}
			if (message.type === 'icon-resolved' && message.payload && typeof message.payload === 'object') {
				const { id, url } = message.payload as { id: number; url: string };
				if (id === iconRequestId) setIconPreview(url);
				return;
			}
			if (message.type === 'save-error' && typeof message.payload === 'string') {
				errorLabel.setLabel(message.payload);
				errorLabel.setProperty('visible', true);
			}
		},
		dispose() {
			if (iconLookupTimer !== undefined) clearTimeout(iconLookupTimer);
			main.destroy();
		},
	};
}
