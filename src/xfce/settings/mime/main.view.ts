// xfce4-settings/dialogs/mime-settings: Default Applications GTK3 view.
import {
	GtkBox, GtkButton, GtkComboBoxText, GtkFrame, GtkGrid, GtkImage, GtkLabel,
	GtkListStore, GtkNotebook, GtkScrolledWindow, GtkTreeView, GtkTreeViewColumn,
} from '../../../vgtk';
import type { ProgramMessage, ViewContext, ViewProgram } from '../../../vgtk/shell';
import type { Category } from './xfce-mime-helper';
import type { MimeAssociationRow, MimeCategoryState } from './main';

interface CategorySection {
	category: Category;
	title: string;
	description: string;
	iconName: string;
}

const internetSections: CategorySection[] = [
	{
		category: 'WebBrowser',
		title: 'Web Browser',
		description: 'The preferred Web Browser will be used to open hyperlinks and display help contents.',
		iconName: 'web-browser',
	},
	{
		category: 'MailReader',
		title: 'Mail Reader',
		description: 'The preferred Mail Reader will be used to compose emails when you click on email addresses.',
		iconName: 'internet-mail',
	},
];

const utilitySections: CategorySection[] = [
	{
		category: 'FileManager',
		title: 'File Manager',
		description: 'The preferred File Manager will be used to browse the contents of folders.',
		iconName: 'system-file-manager',
	},
	{
		category: 'TerminalEmulator',
		title: 'Terminal Emulator',
		description: 'The preferred Terminal Emulator will be used to run commands that require a CLI environment.',
		iconName: 'utilities-terminal',
	},
	{
		category: 'TextEditor',
		title: 'Text Editor',
		description: 'The preferred Text Editor will be used to open and edit plain text files.',
		iconName: 'accessories-text-editor',
	},
];

export function createMimeView(context: ViewContext): ViewProgram {
	const root = new GtkBox({ orientation: 'vertical', spacing: 8, visible: true, vexpand: true, hexpand: true });
	Object.assign(root.element.style, { height: '100%', width: '100%', minWidth: '0', minHeight: '0', padding: '8px 10px 10px 10px', boxSizing: 'border-box', overflow: 'hidden' });

	const notebook = new GtkNotebook({ visible: true, vexpand: true, hexpand: true });
	Object.assign(notebook.element.style, { minHeight: '0', minWidth: '0', overflow: 'hidden' });
	root.packStart(notebook, true, true);

	const combos = new Map<Category, GtkComboBoxText>();
	let syncing = false;

	const buildCategoryPage = (sections: CategorySection[]): GtkBox => {
		const page = new GtkBox({ orientation: 'vertical', spacing: 12, visible: true });
		Object.assign(page.element.style, { padding: '10px 12px', minHeight: '0', minWidth: '0', overflowY: 'auto', overflowX: 'hidden', boxSizing: 'border-box' });
		for (const sec of sections) {
			const frame = new GtkFrame({ visible: true, 'shadow-type': 'none' });
			frame.element.style.minWidth = '0';
			const titleLabel = new GtkLabel({ visible: true, halign: 'start' });
			titleLabel.setMarkup('<b>' + sec.title + '</b>');
			frame.setLabelWidget(titleLabel);

			const grid = new GtkGrid({ 'column-spacing': 12, 'row-spacing': 6, visible: true, 'margin-start': 12, 'margin-top': 6 });
			Object.assign(grid.element.style, { minWidth: '0', width: '100%', gridTemplateColumns: 'auto minmax(0, 1fr)' });
			const img = new GtkImage({ 'icon-name': sec.iconName, 'pixel-size': 32, visible: true, valign: 'start' });
			const desc = new GtkLabel({ label: sec.description, wrap: true, xalign: 0, halign: 'start', visible: true, hexpand: true });
			Object.assign(desc.element.style, { minWidth: '0', maxWidth: '100%' });
			const combo = new GtkComboBoxText({ visible: true, hexpand: true });
			Object.assign(combo.element.style, { minWidth: '0', maxWidth: '100%', width: '100%' });
			combo.connect('changed', () => {
				if (syncing) return;
				const id = combo.getActiveId();
				if (id) context.send('set-helper', { category: sec.category, id });
			});
			combos.set(sec.category, combo);
			grid.attach(img, 0, 0, 1, 2);
			grid.attach(desc, 1, 0, 1, 1);
			grid.attach(combo, 1, 1, 1, 1);
			frame.add(grid);
			page.packStart(frame, false, false);
		}
		return page;
	};

	notebook.appendPage(buildCategoryPage(internetSections), new GtkLabel({ label: 'Internet', visible: true }));
	notebook.appendPage(buildCategoryPage(utilitySections), new GtkLabel({ label: 'Utilities', visible: true }));

	const othersPage = new GtkBox({ orientation: 'vertical', spacing: 6, visible: true, vexpand: true });
	Object.assign(othersPage.element.style, { padding: '12px', minHeight: '0' });
	const mimeStore = new GtkListStore(['string', 'string']);
	const mimeTree = new GtkTreeView({ model: mimeStore, visible: true, 'headers-visible': true });
	mimeTree.appendColumn(new GtkTreeViewColumn({ title: 'MIME Type', textColumn: 0, expand: true }));
	mimeTree.appendColumn(new GtkTreeViewColumn({ title: 'Default Application', textColumn: 1, expand: true }));
	const mimeScroll = new GtkScrolledWindow({ visible: true, 'shadow-type': 'etched-in', 'hscrollbar-policy': 'never', vexpand: true });
	Object.assign(mimeScroll.element.style, { flex: '1 1 auto', minHeight: '0' });
	mimeScroll.add(mimeTree);
	othersPage.packStart(mimeScroll, true, true);
	notebook.appendPage(othersPage, new GtkLabel({ label: 'Others', visible: true }));

	const actions = new GtkBox({ orientation: 'horizontal', spacing: 8, visible: true });
	Object.assign(actions.element.style, { flexShrink: '0', padding: '4px 2px 2px 2px' });
	const helpBtn = new GtkButton({
		label: 'Help',
		image: new GtkImage({ 'icon-name': 'help-browser', 'pixel-size': 16, visible: true }),
		visible: true,
	});
	Object.assign(helpBtn.element.style, { minWidth: '72px', flex: '0 0 auto' });
	helpBtn.connect('clicked', () => context.send('help'));
	const closeBtn = new GtkButton({
		label: 'Close',
		image: new GtkImage({ 'icon-name': 'window-close-symbolic', 'pixel-size': 16, visible: true }),
		visible: true,
	});
	Object.assign(closeBtn.element.style, { minWidth: '72px', flex: '0 0 auto' });
	closeBtn.connect('clicked', () => context.requestClose());
	actions.packStart(helpBtn, false, false);
	actions.packEnd(closeBtn, false, false);
	root.packEnd(actions, false, true);

	context.root.append(root.element);
	context.send('ready');

	return {
		receive(message: ProgramMessage) {
			if (message.type !== 'state' || !message.payload || typeof message.payload !== 'object') return;
			const { categories: catList, associations } = message.payload as unknown as {
				categories: MimeCategoryState[];
				associations: MimeAssociationRow[];
			};
			syncing = true;
			try {
				for (const item of catList) {
					const combo = combos.get(item.category);
					if (!combo) continue;
					combo.removeAll();
					for (const opt of item.options) combo.append(opt.id, opt.name);
					combo.setActiveId(item.selected);
				}
				mimeStore.clear();
				for (const row of associations) mimeStore.append([row.mimeType, row.handler]);
			} finally {
				syncing = false;
			}
		},
		dispose() {
			root.destroy();
		},
	};
}
