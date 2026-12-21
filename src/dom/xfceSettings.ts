// XFCE Settings Manager-inspired dialogs backed by the web Xfconf layer.
// The source map is maintained in docs/XFCE_SETTINGS_SOURCE.md.
import type { DesktopAPI, DesktopWindow } from './types';
import { iconUrl } from './types';
import { openMouseSettings } from './mouse';
import { xfconf, validApplicationsMenuIcon, validPanelBackgroundImage } from './xfconf';
import { panelIds, panelSnapEdge, pluginProperty, readPanelWindow, setPanelEdge } from './xfceLayout';
import { getPanelManager, panelPluginInfo, pluginType } from './panelPlugins';
import { getPanelDialogs } from './panelDialogs';
import { readDirectoryMenuPreferences, saveDirectoryMenuPreferences } from './directoryMenu';
import type { DirectoryMenuPreferences } from './directoryMenu';
import type { ShortcutAction } from './xfconf';
import { openWelcome, readWelcomeOnBoot, saveWelcomeOnBoot } from './welcome';
import { appearancePage, createSettingsMnemonics, mnemonicNotebook, xfwmStylePage } from './appearanceSettings';
import { iconToPanelButtonIcon, openXfceIconChooser } from './xfceIconChooser';
import './xfceSettings.css';

declare const __VIBEOS_BUILD_TIME__: number | undefined;

export function formatCompactBuildAge(buildMs: number, now = Date.now()): string {
	const totalSec = Math.max(0, Math.floor((now - buildMs) / 1000));
	if (totalSec === 0) return 'just now';
	if (totalSec < 60) return `${totalSec}s ago`;
	const totalMin = Math.floor(totalSec / 60);
	if (totalMin < 60) return `${totalMin}m ${totalSec % 60}s ago`;
	const totalHr = Math.floor(totalMin / 60);
	if (totalHr < 24) return `${totalHr}h ${totalMin % 60}m ago`;
	const totalDay = Math.floor(totalHr / 24);
	if (totalDay < 30) return `${totalDay}d ${totalHr % 24}h ago`;
	const totalMo = Math.floor(totalDay / 30);
	if (totalMo < 12) return `${totalMo}mo ${totalDay % 30}d ago`;
	const years = Math.floor(totalMo / 12);
	return `${years}y ${totalMo % 12}mo ago`;
}

export type XfceSettingsPage =
	| 'manager'
	| 'appearance'
	| 'desktop'
	| 'panel'
	| 'window-manager'
	| 'keyboard'
	| 'mouse'
	| 'display'
	| 'editor'
	| 'about'
	| 'session';

interface SettingsItem {
	id: XfceSettingsPage;
	title: string;
	description: string;
	icon: string;
	group: 'Personal' | 'Hardware' | 'System';
}

const settingsItems: SettingsItem[] = [
	{
		id: 'appearance',
		title: 'Appearance',
		description: 'Customize the visual style, colors, icons and fonts',
		icon: 'apps/32/preferences-desktop-theme.png',
		group: 'Personal',
	},
	{
		id: 'desktop',
		title: 'Desktop',
		description: 'Wallpaper, menus and desktop icons',
		icon: 'apps/32/preferences-desktop-wallpaper.png',
		group: 'Personal',
	},
	{
		id: 'panel',
		title: 'Panel',
		description: 'Panel position, appearance and behavior',
		icon: 'categories/24/xfce-system-settings.png',
		group: 'Personal',
	},
	{
		id: 'window-manager',
		title: 'Window Manager',
		description: 'Window borders, title bars and focus behavior',
		icon: 'apps/24/preferences-system-windows.png',
		group: 'Personal',
	},
	{
		id: 'keyboard',
		title: 'Keyboard',
		description: 'Application shortcuts and keyboard behavior',
		icon: 'devices/24/input-keyboard.png',
		group: 'Hardware',
	},
	{
		id: 'mouse',
		title: 'Mouse and Touchpad',
		description: 'Pointer theme, size and movement',
		icon: 'devices/24/input-mouse.png',
		group: 'Hardware',
	},
	{
		id: 'display',
		title: 'Display',
		description: 'Screen and browser viewport information',
		icon: 'devices/24/video-display.png',
		group: 'Hardware',
	},
	{
		id: 'editor',
		title: 'Settings Editor',
		description: 'Edit channels and configuration properties',
		icon: 'categories/24/xfce4-settings.png',
		group: 'System',
	},
	{
		id: 'session',
		title: 'Session and Startup',
		description: 'Welcome screen and startup behavior',
		icon: 'apps/24/preferences-system-session.png',
		group: 'System',
	},
	{
		id: 'about',
		title: 'About vibeOS',
		description: 'Components and build information',
		icon: 'categories/24/xfce4-settings.png',
		group: 'System',
	},
];

const wallpaperOptions = [
	{ label: 'Original wallpaper', value: 'wallpapers/a.png' },
	{ label: 'Wave', value: 'wallpapers/b.png' },
	{ label: 'Test Background', value: 'wallpapers/c.png' },
	{ label: 'Garden Tiles', value: 'wallpapers/GardenTilesCT.png' },
	{ label: 'SystemYA Branded', value: 'wallpapers/SysYABranded.png' },
	{ label: 'SystemYA', value: 'wallpapers/SysYA.png' },
	{ label: 'SystemYA Dark', value: 'wallpapers/SysYADark.png' },
];
const create = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
	const item = document.createElement(tag);
	if (className) item.className = className;
	if (text) item.textContent = text;
	return item;
};
const button = (title: string, callback: () => void, className = ''): HTMLButtonElement => {
	const item = create('button', 'vo-xfce-button ' + className, title);
	item.type = 'button';
	item.addEventListener('click', callback);
	return item;
};
const value = (channel: string, path: string): string | number | boolean => {
	const result = xfconf.getProperty(channel as never, path);
	return typeof result === 'number' || typeof result === 'boolean' || typeof result === 'string' ? result : '';
};
const set = (channel: string, path: string, next: string | number | boolean): void => {
	const assign = xfconf.setProperty.bind(xfconf) as (
		channel: string,
		path: string,
		data: string | number | boolean
	) => void;
	assign(channel, path, next);
};
const field = (title: string, description = ''): { root: HTMLElement; control: HTMLElement } => {
	const root = create('div', 'vo-xfce-field');
	const caption = create('div', 'vo-xfce-field-caption');
	caption.append(create('strong', '', title));
	if (description) caption.append(create('span', '', description));
	const control = create('div', 'vo-xfce-field-control');
	root.append(caption, control);
	return { root, control };
};
const section = (name: string): HTMLElement => {
	const group = create('section', 'vo-xfce-section');
	group.append(create('h3', '', name));
	return group;
};
const notebook = (pages: Array<{ title: string; content: HTMLElement }>, initial = 0): HTMLElement => {
	const root = create('div', 'vo-xfce-notebook');
	const tabs = create('div', 'vo-xfce-notebook-tabs');
	tabs.setAttribute('role', 'tablist');
	const panels = create('div', 'vo-xfce-notebook-panels');
	const buttons: HTMLButtonElement[] = [];
	const show = (index: number): void => {
		pages.forEach((page, i) => {
			page.content.hidden = i !== index;
			buttons[i].classList.toggle('vo-selected', i === index);
			buttons[i].setAttribute('aria-selected', String(i === index));
		});
	};
	pages.forEach((page, index) => {
		const item = button(page.title, () => show(index), 'vo-xfce-notebook-tab');
		item.setAttribute('role', 'tab');
		item.addEventListener('keydown', (event) => {
			if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
			event.preventDefault();
			const next = (index + (event.key === 'ArrowRight' ? 1 : -1) + pages.length) % pages.length;
			show(next);
			buttons[next].focus();
		});
		buttons.push(item);
		tabs.append(item);
		panels.append(page.content);
	});
	root.append(tabs, panels);
	show(Math.min(initial, pages.length - 1));
	return root;
};
const checkbox = (name: string, channel: string, path: string, description = ''): HTMLElement => {
	const wrapper = create('label', 'vo-xfce-check');
	const input = create('input');
	input.type = 'checkbox';
	input.checked = !!value(channel, path);
	input.addEventListener('change', () => set(channel, path, input.checked));
	const text = create('span');
	text.append(create('strong', '', name));
	if (description) text.append(create('small', '', description));
	wrapper.append(input, text);
	return wrapper;
};
const selection = (
	name: string,
	channel: string,
	path: string,
	options: Array<{ label: string; value: string | number }>,
	description = ''
): HTMLElement => {
	const row = field(name, description);
	const select = create('select', 'vo-xfce-select');
	const current = String(value(channel, path));
	for (const option of options) {
		const item = create('option', '', option.label);
		item.value = String(option.value);
		item.selected = current === item.value;
		select.append(item);
	}
	select.addEventListener('change', () => {
		const next = options.find((option) => String(option.value) === select.value);
		if (next) set(channel, path, next.value);
	});
	row.control.append(select);
	return row.root;
};
const range = (
	name: string,
	channel: string,
	path: string,
	min: number,
	max: number,
	step = 1,
	unit = '',
	description = ''
): HTMLElement => {
	const row = field(name, description);
	const input = create('input');
	input.type = 'range';
	input.min = String(min);
	input.max = String(max);
	input.step = String(step);
	input.value = String(value(channel, path) || min);
	const result = create('output', '', input.value + unit);
	input.addEventListener('input', () => {
		result.textContent = input.value + unit;
		set(channel, path, Number(input.value));
	});
	row.control.append(input, result);
	return row.root;
};
const colors = (name: string, channel: string, path: string): HTMLElement => {
	const row = field(name);
	const input = create('input');
	input.type = 'color';
	const current = String(value(channel, path));
	input.value = /^#[\da-f]{6}$/i.test(current) ? current : '#1c1c1c';
	const output = create('output', '', input.value);
	input.addEventListener('input', () => {
		output.textContent = input.value;
		set(channel, path, input.value);
	});
	row.control.append(input, output);
	return row.root;
};

// The Appearance dialog lives in appearanceSettings.ts (xfce4-appearance-settings).
const appearance = (addCleanup: (cleanup: () => void) => void, openWindowManager: () => void): HTMLElement =>
	appearancePage(addCleanup, openWindowManager);

const desktopPage = (api: DesktopAPI): HTMLElement => {
	const root = create('div', 'vo-xfce-page-content');
	const background = section('Background');
	const tiles = create('div', 'vo-xfce-wallpapers');
	const draw = (): void => {
		const current = api.getWallpaper();
		tiles.replaceChildren();
		for (const wallpaper of wallpaperOptions) {
			const tile = button(
				'',
				() => {
					api.changeWallpaper(wallpaper.value);
					set('xfdesktop', '/backdrop/screen0/monitor0/workspace0/last-image', wallpaper.value);
					draw();
				},
				'vo-xfce-wallpaper'
			);
			tile.title = wallpaper.label;
			tile.classList.toggle('vo-selected', current === wallpaper.value);
			const image = create('img');
			image.src = iconUrl(wallpaper.value);
			image.alt = '';
			tile.append(image, create('span', '', wallpaper.label));
			tiles.append(tile);
		}
	};
	draw();
	background.append(create('p', 'vo-xfce-muted', 'Choose a background for the desktop.'), tiles);
	const icons = section('Icons');
	icons.append(
		selection(
			'Icon type',
			'xfdesktop',
			'/desktop-icons/style',
			[
				{ label: 'None', value: 'none' },
				{ label: 'Minimal', value: 'minimal' },
				{ label: 'Standard', value: 'normal' },
			],
			'Window groups continue to appear in the panel.'
		)
	);
	icons.append(range('Icon size', 'xfdesktop', '/desktop-icons/icon-size', 16, 128, 8, ' px'));
	icons.append(
		checkbox(
			'Show Home icon',
			'xfdesktop',
			'/desktop-icons/show-home',
			'Display the Home folder icon on the desktop.'
		)
	);
	root.append(
		notebook([
			{ title: 'Background', content: background },
			{ title: 'Desktop Icons', content: icons },
		])
	);
	return root;
};
export type PanelPreferencesTab = 'Display' | 'Appearance' | 'Items' | 'Applications Menu' | 'Directory Menu';
// panel/panel-preferences-dialog.c: a panel selector with add and remove
// buttons above the Display, Appearance and Items tabs of the chosen panel.
const panelPage = (
	api: DesktopAPI,
	addCleanup: (cleanup: () => void) => void,
	initialTab: PanelPreferencesTab = 'Display',
	initialPanel = 0
): HTMLElement => {
	const root = create('div', 'vo-xfce-page-content');
	const channel = 'xfce4-panel';
	let panelId = panelIds().includes(initialPanel) ? initialPanel : (panelIds()[0] ?? 0);
	const key = (name: string): string => '/panels/panel-' + panelId + '/' + name;
	const selector = create('div', 'vo-xfce-plugin-toolbar vo-xfce-panel-selector');
	const panelSelect = create('select', 'vo-xfce-select');
	panelSelect.setAttribute('aria-label', 'Panel');
	const addPanel = button('+', () => {
		const manager = getPanelManager();
		if (!manager) return;
		panelId = manager.addPanel();
		drawPanel();
	});
	addPanel.title = 'Add a new panel';
	addPanel.setAttribute('aria-label', addPanel.title);
	const removePanel = button('−', () => getPanelDialogs()?.removePanel(panelId));
	removePanel.title = 'Remove the currently selected panel';
	removePanel.setAttribute('aria-label', removePanel.title);
	panelSelect.addEventListener('change', () => {
		panelId = Number(panelSelect.value);
		drawPanel();
	});
	selector.append(panelSelect, addPanel, removePanel);
	root.append(selector);
	const display = create('div', 'vo-xfce-page-content');
	const appearance = create('div', 'vo-xfce-page-content');
	const items = section('Items');
	const pluginsSection = create('div', 'vo-xfce-panel-plugins');
	items.append(pluginsSection);
	let selectedPlugin: number | null = null;
	const tool = (label: string, title: string, activate: () => void): HTMLButtonElement => {
		const node = button(label, activate, 'vo-xfce-panel-plugin-tool');
		node.title = title;
		node.setAttribute('aria-label', title);
		return node;
	};
	const pluginName = (plugin: number): string => {
		const type = pluginType(plugin);
		if (!type) return 'Plugin';
		if (type === 'launcher') {
			const first = pluginProperty<readonly string[]>(plugin, 'items')[0];
			if (first) return first.replace(/^https?:\/\//, '');
		}
		return panelPluginInfo[type].name;
	};
	const drawItems = (): void => {
		const manager = getPanelManager();
		const dialogs = getPanelDialogs();
		const entries = manager?.items(panelId) ?? [];
		if (selectedPlugin === null || !entries.some((entry) => entry.id === selectedPlugin))
			selectedPlugin = entries[0]?.id ?? null;
		const list = create('div', 'vo-xfce-panel-plugin-list');
		list.setAttribute('role', 'listbox');
		list.setAttribute('aria-label', 'Panel ' + panelId + ' items');
		entries.forEach((entry) => {
			const info = panelPluginInfo[entry.type];
			const row = create('div', 'vo-xfce-panel-plugin-item');
			row.setAttribute('role', 'option');
			row.setAttribute('aria-selected', String(entry.id === selectedPlugin));
			row.dataset.pluginId = 'plugin-' + entry.id;
			row.dataset.pluginType = entry.type;
			row.title = 'Internal name: ' + entry.type + '-' + entry.id;
			const icon = create('img');
			icon.alt = '';
			icon.src = iconUrl(info.icon);
			row.append(icon, create('span', 'vo-xfce-panel-plugin-name', pluginName(entry.id)));
			row.addEventListener('click', () => {
				selectedPlugin = entry.id;
				drawItems();
			});
			row.addEventListener('dblclick', () => dialogs?.properties(entry.id));
			list.append(row);
		});
		if (!entries.length) list.append(create('p', 'vo-xfce-muted', 'This panel has no items.'));
		const index = entries.findIndex((entry) => entry.id === selectedPlugin);
		const selected = entries[index];
		const toolbar = create('div', 'vo-xfce-plugin-toolbar');
		const add = tool('+', 'Add a new item', () => dialogs?.addItems(panelId));
		const remove = tool('−', 'Remove the currently selected item', () => {
			if (!selected) return;
			dialogs?.confirm(
				{
					title: 'Remove',
					primary: 'Are you sure that you want to remove "' + pluginName(selected.id) + '"?',
					secondary: 'If you remove the item from the panel, it is permanently lost.',
					accept: 'Remove',
					icon: 'actions/32/list-remove.png',
				},
				() => getPanelManager()?.removePlugin(selected.id)
			);
		});
		const up = tool('↑', 'Move the currently selected item up by one row', () => {
			if (selected) manager?.movePlugin(selected.id, -1);
			drawItems();
		});
		const down = tool('↓', 'Move the currently selected item down by one row', () => {
			if (selected) manager?.movePlugin(selected.id, 1);
			drawItems();
		});
		const edit = tool('Edit', 'Edit the currently selected item', () => {
			if (selected) dialogs?.properties(selected.id);
		});
		const about = tool('About', 'Show about information of the currently selected item', () => {
			if (selected) dialogs?.about(selected.id);
		});
		add.disabled = !dialogs;
		remove.disabled = !selected || !dialogs;
		up.disabled = !selected || index <= 0;
		down.disabled = !selected || index >= entries.length - 1;
		edit.disabled = !selected || !dialogs || !panelPluginInfo[selected.type].configurable;
		about.disabled = !selected || !dialogs;
		toolbar.append(add, remove, up, down, edit, about);
		pluginsSection.replaceChildren(list, toolbar);
		// The Docklike launcher list below applies only to a panel holding Docklike.
		const docklike = entries.some((entry) => entry.type === 'docklike');
		for (const node of items.children)
			if (node instanceof HTMLElement && node !== pluginsSection && node.tagName !== 'H3')
				node.hidden = !docklike;
	};
	const numberRange = (
		title: string,
		name: string,
		min: number,
		max: number,
		unit = '',
		description = ''
	): HTMLElement => range(title, channel, key(name), min, max, 1, unit, description);
	const drawPanel = (): void => {
		const ids = panelIds();
		if (!ids.includes(panelId)) panelId = ids[0] ?? 0;
		panelSelect.replaceChildren(
			...ids.map((id) => {
				const option = create('option', '', 'Panel ' + id);
				option.value = String(id);
				option.selected = id === panelId;
				return option;
			})
		);
		removePanel.disabled = ids.length < 2;
		const config = readPanelWindow(panelId);
		const general = section('General');
		general.append(
			selection('Mode', channel, key('mode'), [
				{ label: 'Horizontal', value: 0 },
				{ label: 'Vertical', value: 1 },
				{ label: 'Deskbar', value: 2 },
			]),
			selection('Output', channel, key('output-name'), [
				{ label: 'Automatic', value: '' },
				{ label: 'Primary', value: 'Primary' },
			])
		);
		// The screen edge the panel is attached to. Upstream sets this by
		// dragging the panel handles; the select is the keyboard path.
		const edgeRow = field(
			'Panel position',
			'Attach the panel to a screen edge. Unlock the panel to drag it anywhere.'
		);
		const edgeSelect = create('select', 'vo-xfce-select');
		const edge = panelSnapEdge(config);
		for (const [value, label] of [
			['top', 'Top'],
			['bottom', 'Bottom'],
			['left', 'Left'],
			['right', 'Right'],
			['none', 'Floating'],
		] as const) {
			const option = create('option', '', label);
			option.value = value;
			option.selected = edge === value;
			option.disabled = value === 'none';
			edgeSelect.append(option);
		}
		edgeSelect.addEventListener('change', () => {
			if (edgeSelect.value !== 'none')
				setPanelEdge(panelId, edgeSelect.value as 'top' | 'bottom' | 'left' | 'right');
		});
		edgeRow.control.append(edgeSelect);
		general.append(
			edgeRow.root,
			checkbox('Lock panel', channel, key('position-locked'), 'Prevents accidental movement of the panel.'),
			checkbox('Reserve space on screen edges for the panel', channel, key('enable-struts')),
			checkbox('Keep panel below windows', channel, key('keep-below')),
			selection('Automatically hide the panel', channel, key('autohide-behavior'), [
				{ label: 'Never', value: 0 },
				{ label: 'Intelligently', value: 1 },
				{ label: 'Always', value: 2 },
			])
		);
		const measurements = section('Measurements');
		measurements.append(
			numberRange('Row size', 'size', 16, 128, ' px', 'Row size (pixels)'),
			numberRange('Number of rows', 'nrows', 1, 6),
			numberRange('Length', 'length', 1, 100, '%'),
			checkbox('Automatically increase the length', channel, key('length-adjust'))
		);
		display.replaceChildren(general, measurements);
		const background = section('Background');
		background.append(
			selection('Background style', channel, key('background-style'), [
				{ label: 'None (use system style)', value: 0 },
				{ label: 'Solid color', value: 1 },
				{ label: 'Background image', value: 2 },
			]),
			colors('Color', channel, key('background-rgba')),
			selection('File', channel, key('background-image'), [
				{ label: '(None)', value: '' },
				...wallpaperOptions.filter((option) => validPanelBackgroundImage(option.value)),
			])
		);
		const icons = section('Icons');
		const automatic = create('label', 'vo-xfce-check');
		const automaticInput = create('input');
		automaticInput.type = 'checkbox';
		automaticInput.checked = config.iconSize === 0;
		automaticInput.addEventListener('change', () =>
			set(channel, key('icon-size'), automaticInput.checked ? 0 : Math.max(16, readPanelWindow(panelId).size - 4))
		);
		const automaticText = create('span');
		automaticText.append(create('strong', '', 'Adjust size automatically'));
		automatic.append(automaticInput, automaticText);
		const fixed = numberRange('Fixed icon size', 'icon-size', 8, 128, ' px', 'Fixed icon size (pixels)');
		fixed.hidden = config.iconSize === 0;
		icons.append(automatic, fixed);
		const opacity = section('Opacity');
		opacity.append(
			numberRange('Enter', 'enter-opacity', 0, 100, '%'),
			numberRange('Leave', 'leave-opacity', 0, 100, '%')
		);
		appearance.replaceChildren(background, icons, opacity);
		const style = config.backgroundStyle;
		for (const row of background.querySelectorAll<HTMLElement>('.vo-xfce-field')) {
			const caption = row.querySelector('strong')?.textContent;
			if (caption === 'Color') row.hidden = style !== 1;
			if (caption === 'File') row.hidden = style !== 2;
		}
		drawItems();
	};
	// Redraw when this or another view changes the panel configuration, but
	// not while the user drags a range slider in this page.
	let queued = false;
	const unsubscribePanel = xfconf.subscribe(
		(change) => {
			if (queued) return;
			const rangeActive =
				document.activeElement instanceof HTMLInputElement &&
				document.activeElement.type === 'range' &&
				root.contains(document.activeElement);
			if (
				rangeActive &&
				change.path.startsWith('/panels/panel-' + panelId + '/') &&
				change.path !== key('plugin-ids')
			)
				return;
			queued = true;
			requestAnimationFrame(() => {
				queued = false;
				if (!root.isConnected) return;
				const focused = document.activeElement;
				const inside =
					focused instanceof HTMLElement && root.contains(focused) && !pluginsSection.contains(focused);
				if (inside && change.path.startsWith('/plugins/')) {
					drawItems();
					return;
				}
				if (inside && focused instanceof HTMLSelectElement) {
					const caption = focused.closest('.vo-xfce-field')?.querySelector('strong')?.textContent;
					drawPanel();
					const again = [...root.querySelectorAll<HTMLElement>('.vo-xfce-field')]
						.find((row) => row.querySelector('strong')?.textContent === caption)
						?.querySelector<HTMLSelectElement>('select');
					again?.focus();
					return;
				}
				drawPanel();
			});
		},
		{ channel }
	);
	addCleanup(unsubscribePanel);
	const directorySettings = section('Directory Menu');
	directorySettings.classList.add('vo-directory-menu-settings');
	directorySettings.append(
		create(
			'p',
			'vo-xfce-muted',
			'Browse the guest filesystem using the upstream XFCE Directory Menu controls. Changes apply to the live panel.'
		)
	);
	const directoryState = readDirectoryMenuPreferences();
	const directoryError = create('p', 'vo-xfce-muted');
	directoryError.setAttribute('role', 'status');
	const updateDirectory = (patch: Partial<DirectoryMenuPreferences>): void => {
		try {
			saveDirectoryMenuPreferences({ ...readDirectoryMenuPreferences(), ...patch });
			directoryError.textContent = '';
		} catch (error) {
			directoryError.textContent = error instanceof Error ? error.message : 'Invalid Directory Menu settings';
		}
	};
	const base = field('Base directory', 'Absolute guest filesystem path, such as /home/user/Desktop.');
	const baseInput = create('input', 'vo-xfce-input');
	baseInput.type = 'text';
	baseInput.value = directoryState.baseDirectory;
	baseInput.setAttribute('aria-label', 'Directory Menu base directory');
	baseInput.addEventListener('change', () => updateDirectory({ baseDirectory: baseInput.value }));
	base.control.append(baseInput);
	directorySettings.append(base.root);
	const pattern = field('File pattern', 'Empty shows only folders; use *.txt or *.txt;*.md to include files.');
	const patternInput = create('input', 'vo-xfce-input');
	patternInput.type = 'text';
	patternInput.value = directoryState.filePattern;
	patternInput.setAttribute('aria-label', 'Directory Menu file pattern');
	patternInput.addEventListener('change', () => updateDirectory({ filePattern: patternInput.value }));
	pattern.control.append(patternInput);
	directorySettings.append(pattern.root);
	const directoryIconRow = field('Directory Menu icon', 'Choose an installed Tango image or a safe HTTPS image URL.');
	const directoryIconSelect = create('select', 'vo-xfce-select');
	directoryIconSelect.setAttribute('aria-label', 'Directory Menu icon');
	const directoryIconChoices = [
		{ title: 'Home Folder', path: 'places/16/folder-home.png' },
		{ title: 'Documents Folder', path: 'places/16/folder-documents.png' },
		{ title: 'Folder', path: 'places/16/folder.png' },
		{ title: 'Downloads Folder', path: 'places/16/folder-downloads.png' },
		{ title: 'Custom installed Tango icon or HTTPS URL', path: '__custom__' },
	];
	for (const choice of directoryIconChoices) {
		const option = create('option', '', choice.title);
		option.value = choice.path;
		directoryIconSelect.append(option);
	}
	const directoryIconCustom = create('input', 'vo-xfce-appmenu-icon-path');
	directoryIconCustom.type = 'text';
	directoryIconCustom.maxLength = 320;
	directoryIconCustom.placeholder = 'places/16/folder.png or https://...';
	directoryIconCustom.setAttribute('aria-label', 'Custom Directory Menu icon');
	directoryIconSelect.value = directoryIconChoices.some((choice) => choice.path === directoryState.iconName)
		? directoryState.iconName
		: '__custom__';
	directoryIconCustom.hidden = directoryIconSelect.value !== '__custom__';
	directoryIconCustom.value = directoryIconSelect.value === '__custom__' ? directoryState.iconName : '';
	directoryIconSelect.addEventListener('change', () => {
		directoryIconCustom.hidden = directoryIconSelect.value !== '__custom__';
		if (directoryIconSelect.value !== '__custom__') updateDirectory({ iconName: directoryIconSelect.value });
	});
	directoryIconCustom.addEventListener('change', () =>
		updateDirectory({ iconName: directoryIconCustom.value.trim() })
	);
	const directoryIconBrowse = button('Select Icon...', () => {
		void openXfceIconChooser({
			api,
			initialIcon: readDirectoryMenuPreferences().iconName,
		}).then((chosen) => {
			if (!chosen) return;
			const mapped = iconToPanelButtonIcon(chosen);
			if (!mapped) {
				directoryError.textContent = 'Choose a Tango theme icon or HTTPS image URL for the Directory Menu.';
				return;
			}
			directoryIconSelect.value = directoryIconChoices.some((choice) => choice.path === mapped)
				? mapped
				: '__custom__';
			directoryIconCustom.hidden = directoryIconSelect.value !== '__custom__';
			directoryIconCustom.value = directoryIconSelect.value === '__custom__' ? mapped : '';
			updateDirectory({ iconName: mapped });
		});
	});
	const directoryIconControls = create('div', 'vo-xfce-appmenu-icon-controls');
	directoryIconControls.append(directoryIconSelect, directoryIconBrowse, directoryIconCustom);
	directoryIconRow.control.append(directoryIconControls);
	directorySettings.append(directoryIconRow.root);
	const sortField = field('Sort entries');
	const sortSelect = create('select', 'vo-xfce-select');
	sortSelect.setAttribute('aria-label', 'Directory Menu sort mode');
	for (const [value, label] of [
		['name', 'Name'],
		['modified', 'Modification date'],
		['size', 'Size'],
	] as const) {
		const option = create('option', '', label);
		option.value = value;
		option.selected = directoryState.sortMode === value;
		sortSelect.append(option);
	}
	sortSelect.addEventListener('change', () =>
		updateDirectory({ sortMode: sortSelect.value as DirectoryMenuPreferences['sortMode'] })
	);
	sortField.control.append(sortSelect);
	directorySettings.append(sortField.root);
	const directoryCheck = (
		title: string,
		key: keyof Pick<
			DirectoryMenuPreferences,
			'hiddenFiles' | 'sortReversed' | 'openFolder' | 'openInTerminal' | 'newFolder' | 'newDocument'
		>
	): HTMLElement => {
		const wrapper = create('label', 'vo-xfce-check');
		const input = create('input');
		input.type = 'checkbox';
		input.checked = directoryState[key];
		input.setAttribute('aria-label', title);
		input.addEventListener('change', () => updateDirectory({ [key]: input.checked }));
		wrapper.append(input, create('span', '', title));
		return wrapper;
	};
	directorySettings.append(
		directoryCheck('Show hidden files', 'hiddenFiles'),
		directoryCheck('Reverse sort order', 'sortReversed'),
		directoryCheck('Show Open Folder', 'openFolder'),
		directoryCheck('Show Open in Terminal', 'openInTerminal'),
		directoryCheck('Show Create Folder', 'newFolder'),
		directoryCheck('Show Create Text Document', 'newDocument'),
		directoryError
	);
	items.append(
		create(
			'p',
			'vo-xfce-muted',
			'The Docklike panel groups application windows, preserves pinned launchers, and supports drag-and-drop ordering. Right-click an icon to pin or unpin it.'
		)
	);
	const list = create('div', 'vo-xfce-panel-items');
	const drawDockItems = (): void => {
		list.replaceChildren();
		const entries = api.panel?.listItems() ?? [];
		if (!entries.length) {
			list.append(create('p', 'vo-xfce-muted', 'No panel launchers available.'));
			return;
		}
		entries.forEach((entry, index) => {
			const row = create('div', 'vo-xfce-panel-item');
			row.dataset.appId = entry.id;
			const icon = create('img');
			icon.alt = '';
			icon.src = entry.icon;
			const description = create('span', 'vo-xfce-panel-item-name');
			description.append(
				create('strong', '', entry.title),
				create('small', '', entry.running ? 'Running' : 'Launcher')
			);
			const pin = create('label', 'vo-xfce-panel-pin');
			const pinInput = create('input');
			pinInput.type = 'checkbox';
			pinInput.checked = entry.pinned;
			pinInput.disabled = !entry.pinnable;
			pinInput.setAttribute('aria-label', 'Pin ' + entry.title);
			pinInput.addEventListener('change', () => {
				api.panel?.pin(entry.id, pinInput.checked);
				drawDockItems();
			});
			pin.append(pinInput, create('span', '', 'Pinned'));
			const up = button(
				'↑',
				() => {
					api.panel?.move(entry.id, 'up');
					drawDockItems();
				},
				'vo-xfce-panel-reorder'
			);
			up.title = 'Move ' + entry.title + ' left';
			up.setAttribute('aria-label', up.title);
			up.disabled = index === 0;
			const down = button(
				'↓',
				() => {
					api.panel?.move(entry.id, 'down');
					drawDockItems();
				},
				'vo-xfce-panel-reorder'
			);
			down.title = 'Move ' + entry.title + ' right';
			down.setAttribute('aria-label', down.title);
			down.disabled = index === entries.length - 1;
			row.append(icon, description, pin, up, down);
			list.append(row);
		});
	};
	items.append(list, button('Refresh Items', drawDockItems));
	drawDockItems();
	drawPanel();
	const applicationsMenu = section('Applications Menu');
	applicationsMenu.append(
		create(
			'p',
			'vo-xfce-muted',
			'Configure the Applications Menu plugin button and menu presentation. Settings are saved in the xfce4-panel channel.'
		)
	);
	const preview = create('div', 'vo-xfce-appmenu-preview');
	const previewButton = create('div', 'vo-xfce-appmenu-preview-button');
	const previewIcon = create('img');
	previewIcon.alt = '';
	const previewTitle = create('span');
	previewButton.append(previewIcon, previewTitle);
	preview.append(previewButton);
	const updatePreview = (): void => {
		const configured = xfconf.getProperty('xfce4-panel', '/plugins/plugin-1/button-icon');
		previewIcon.src = /^https:\/\//.test(configured) ? configured : iconUrl(configured.replace(/^\/tango\//, ''));
		previewTitle.textContent = xfconf.getProperty('xfce4-panel', '/plugins/plugin-1/button-title');
		previewTitle.hidden = !xfconf.getProperty('xfce4-panel', '/plugins/plugin-1/show-button-title');
		previewButton.title = previewTitle.textContent || 'Applications';
	};
	const iconRow = field('Button icon', 'Select an installed Tango icon or specify a secure HTTPS image URL.');
	const iconSelect = create('select', 'vo-xfce-select');
	iconSelect.setAttribute('aria-label', 'Applications menu button icon');
	const iconChoices = [
		{ label: 'Original vibeOS icon', value: 'applications-button.png' },
		{ label: 'Start Here', value: 'places/24/start-here.png' },
		{ label: 'Linux Mint Start', value: 'places/24/start-here-linux-mint.png' },
		{ label: 'GNOME Main Menu', value: 'places/24/gnome-main-menu.png' },
		{ label: 'Applications System', value: 'categories/24/applications-system.png' },
		{ label: 'Xfce Settings', value: 'categories/24/xfce4-settings.png' },
		{ label: 'Other installed icon or HTTPS URL', value: '__custom__' },
	];
	for (const choice of iconChoices) {
		const option = create('option', '', choice.label);
		option.value = choice.value;
		iconSelect.append(option);
	}
	const customIcon = create('input', 'vo-xfce-appmenu-icon-path');
	customIcon.type = 'text';
	customIcon.maxLength = 320;
	customIcon.placeholder = 'places/24/start-here.png or https://...';
	customIcon.setAttribute('aria-label', 'Custom applications menu icon');
	const initialIcon = xfconf.getProperty('xfce4-panel', '/plugins/plugin-1/button-icon');
	iconSelect.value = iconChoices.some((choice) => choice.value === initialIcon) ? initialIcon : '__custom__';
	customIcon.value = iconSelect.value === '__custom__' ? initialIcon : '';
	customIcon.hidden = iconSelect.value !== '__custom__';
	const iconError = create('small', 'vo-xfce-appmenu-error');
	iconError.setAttribute('role', 'status');
	const commitIcon = (next: string): void => {
		if (!validApplicationsMenuIcon(next)) {
			iconError.textContent = 'Choose an installed Tango icon or a valid HTTPS image URL.';
			return;
		}
		try {
			set('xfce4-panel', '/plugins/plugin-1/button-icon', next);
			iconError.textContent = '';
			updatePreview();
		} catch (error) {
			iconError.textContent = error instanceof Error ? error.message : String(error);
		}
	};
	iconSelect.addEventListener('change', () => {
		customIcon.hidden = iconSelect.value !== '__custom__';
		iconError.textContent = '';
		if (iconSelect.value !== '__custom__') commitIcon(iconSelect.value);
	});
	customIcon.addEventListener('change', () => commitIcon(customIcon.value.trim()));
	const iconBrowse = button('Select Icon...', () => {
		void openXfceIconChooser({
			api,
			initialIcon: xfconf.getProperty('xfce4-panel', '/plugins/plugin-1/button-icon'),
		}).then((chosen) => {
			if (!chosen) return;
			const mapped = iconToPanelButtonIcon(chosen);
			if (!mapped) {
				iconError.textContent = 'Choose a Tango theme icon or HTTPS image URL for the Applications Menu.';
				return;
			}
			iconSelect.value = iconChoices.some((choice) => choice.value === mapped) ? mapped : '__custom__';
			customIcon.hidden = iconSelect.value !== '__custom__';
			customIcon.value = iconSelect.value === '__custom__' ? mapped : '';
			commitIcon(mapped);
		});
	});
	const iconControls = create('div', 'vo-xfce-appmenu-icon-controls');
	iconControls.append(iconSelect, iconBrowse, customIcon, iconError);
	iconRow.control.append(iconControls);
	applicationsMenu.append(iconRow.root);
	const titleRow = field('Button title');
	const titleInput = create('input', 'vo-xfce-appmenu-title-input');
	titleInput.type = 'text';
	titleInput.maxLength = 64;
	titleInput.value = xfconf.getProperty('xfce4-panel', '/plugins/plugin-1/button-title');
	const titleError = create('small', 'vo-xfce-appmenu-error');
	titleError.setAttribute('role', 'status');
	titleInput.addEventListener('change', () => {
		try {
			set('xfce4-panel', '/plugins/plugin-1/button-title', titleInput.value);
			titleError.textContent = '';
			updatePreview();
		} catch (error) {
			titleError.textContent = error instanceof Error ? error.message : String(error);
		}
	});
	titleRow.control.append(titleInput, titleError);
	applicationsMenu.append(titleRow.root);
	applicationsMenu.append(
		checkbox('Show button title', 'xfce4-panel', '/plugins/plugin-1/show-button-title'),
		checkbox(
			'Show generic names',
			'xfce4-panel',
			'/plugins/plugin-1/show-generic-names',
			'Use generic application descriptions where available.'
		),
		checkbox('Show menu icons', 'xfce4-panel', '/plugins/plugin-1/show-menu-icons'),
		checkbox('Show tooltips', 'xfce4-panel', '/plugins/plugin-1/show-tooltips')
	);
	const customMenu = create('label', 'vo-xfce-check');
	const customMenuInput = create('input');
	customMenuInput.type = 'checkbox';
	customMenuInput.disabled = true;
	customMenuInput.checked = false;
	customMenu.append(
		customMenuInput,
		create('span', '', 'Use custom menu file (unsupported: the web desktop has no Xfce .menu parser)')
	);
	applicationsMenu.append(customMenu);
	const unsubscribe = xfconf.subscribe(
		(change) => {
			if (change.path.startsWith('/plugins/plugin-1/')) updatePreview();
		},
		{ channel: 'xfce4-panel' }
	);
	addCleanup(unsubscribe);
	updatePreview();
	applicationsMenu.append(preview);
	root.append(
		notebook(
			[
				{ title: 'Display', content: display },
				{ title: 'Appearance', content: appearance },
				{ title: 'Items', content: items },
				{ title: 'Applications Menu', content: applicationsMenu },
				{ title: 'Directory Menu', content: directorySettings },
			],
			['Display', 'Appearance', 'Items', 'Applications Menu', 'Directory Menu'].indexOf(initialTab)
		)
	);
	return root;
};
const windowManagerPage = (addCleanup: (cleanup: () => void) => void): HTMLElement => {
	const root = create('div', 'vo-xfce-page-content');
	// The Style tab follows xfwm4-settings; see appearanceSettings.ts.
	const mnemonics = createSettingsMnemonics();
	const style = xfwmStylePage(addCleanup, mnemonics);
	const keyboard = section('Keyboard');
	keyboard.append(
		create('p', 'vo-xfce-muted', 'Keyboard shortcuts for window actions can be changed in the Keyboard settings.')
	);
	const focus = section('Focus');
	focus.append(
		checkbox('Give focus to newly opened windows', 'xfwm4', '/general/focus_new'),
		checkbox('Raise windows when clicked', 'xfwm4', '/general/raise_on_click')
	);
	const advanced = section('Advanced');
	advanced.append(
		checkbox('Snap windows to screen borders', 'xfwm4', '/general/snap_to_border'),
		range('Snap distance', 'xfwm4', '/general/snap_width', 0, 64, 2, ' px'),
		range('Window opacity', 'xfwm4', '/general/opacity', 0.3, 1, 0.05)
	);
	root.append(
		mnemonicNotebook(
			[
				{ title: '_Style', content: style },
				{ title: '_Keyboard', content: keyboard },
				{ title: '_Focus', content: focus },
				{ title: '_Advanced', content: advanced },
			],
			mnemonics
		)
	);
	addCleanup(mnemonics.attach(root));
	return root;
};
const shortcuts: Array<{ id: ShortcutAction; label: string }> = [
	{ id: '/commands/launch-terminal', label: 'Open Terminal' },
	{ id: '/commands/launch-browser', label: 'Open vibeBrowser' },
	{ id: '/commands/show-desktop', label: 'Show Desktop' },
	{ id: '/commands/close-window', label: 'Close Active Window' },
	{ id: '/commands/switch-window', label: 'Cycle Windows' },
	{ id: '/commands/maximize-window', label: 'Maximize or Restore Active Window' },
	{ id: '/commands/screenshot', label: 'Screenshot' },
	{ id: '/commands/next-workspace', label: 'Next Workspace' },
	{ id: '/commands/custom/open-settings', label: 'Open Settings Manager' },
	{ id: '/commands/custom/show-applications', label: 'Show Applications Menu' },
	{ id: '/commands/custom/show-whisker-menu', label: 'Show Whisker Menu (xfce4-popup-whiskermenu)' },
	{ id: '/commands/custom/popup-applications-menu', label: 'Show Applications Menu (xfce4-popup-applicationsmenu)' },
	{ id: '/commands/custom/desktop-menu', label: 'Show Desktop Menu (xfdesktop --menu)' },
	{ id: '/commands/custom/window-minimize', label: 'Minimize Active Window' },
	{ id: '/commands/custom/open-terminal', label: 'Custom Terminal Shortcut' },
	{ id: '/commands/custom/open-browser', label: 'Custom Browser Shortcut' },
	{ id: '/commands/custom/window-close', label: 'Custom Close Window' },
	{ id: '/commands/custom/window-maximize', label: 'Custom Maximize Window' },
	{ id: '/commands/custom/window-cycle', label: 'Custom Cycle Windows' },
];
const keyboardPage = (): HTMLElement => {
	const root = create('div', 'vo-xfce-page-content');
	const application = section('Application Shortcuts');
	application.append(
		create(
			'p',
			'vo-xfce-muted',
			'Select a row and press Edit to change its keyboard shortcut. Conflicting shortcuts must be resolved before saving. Screenshot and workspace switching are not yet bound to browser actions.'
		)
	);
	application.append(checkbox('Enable application shortcuts', 'xfce4-keyboard-shortcuts', '/general/enabled'));
	const table = create('table', 'vo-xfce-shortcut-table');
	const thead = create('thead');
	const head = create('tr');
	head.append(create('th', '', 'Action'), create('th', '', 'Shortcut'));
	thead.append(head);
	const body = create('tbody');
	table.append(thead, body);
	let selected: ShortcutAction | null = null;
	const details = create('div', 'vo-xfce-shortcut-actions');
	const status = create('p', 'vo-xfce-muted');
	const record = (): Record<string, string> => {
		const config = xfconf.getChannel('xfce4-keyboard-shortcuts');
		const map: Record<string, string> = {};
		for (const item of shortcuts) {
			const value = config[item.id];
			map[item.id] = typeof value === 'string' ? value : '';
		}
		return map;
	};
	const draw = (): void => {
		const records = record();
		body.replaceChildren();
		for (const item of shortcuts) {
			const row = create('tr');
			row.dataset.action = item.id;
			row.classList.toggle('vo-selected', selected === item.id);
			row.tabIndex = 0;
			row.append(create('td', '', item.label), create('td', '', records[item.id] || 'Disabled'));
			const choose = () => {
				selected = item.id;
				draw();
			};
			row.addEventListener('click', choose);
			row.addEventListener('keydown', (event) => {
				if (event.key === 'Enter' || event.key === ' ') {
					event.preventDefault();
					choose();
				}
			});
			body.append(row);
		}
	};
	const capture = (): void => {
		if (!selected) return;
		const action = selected;
		const overlay = create('div', 'vo-xfce-shortcut-capture');
		overlay.tabIndex = 0;
		overlay.setAttribute('role', 'dialog');
		overlay.setAttribute('aria-label', 'Capture keyboard shortcut');
		const prompt = create('strong', '', 'Press a key combination');
		const hint = create(
			'p',
			'',
			'Press Escape to cancel. Include Ctrl, Alt, Shift or Super for application commands.'
		);
		const fail = create('p', 'vo-xfce-shortcut-error');
		const close = () => overlay.remove();
		overlay.append(prompt, hint, fail, button('Cancel', close));
		overlay.addEventListener(
			'keydown',
			(event) => {
				event.stopImmediatePropagation();
				event.preventDefault();
				if (event.key === 'Escape') {
					close();
					return;
				}
				if (['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return;
				const parts = [
					event.ctrlKey ? 'Ctrl' : '',
					event.altKey ? 'Alt' : '',
					event.shiftKey ? 'Shift' : '',
					event.metaKey ? 'Super' : '',
					event.key.length === 1 ? event.key.toUpperCase() : event.key,
				].filter(Boolean);
				if (parts.length < 2) {
					fail.textContent = 'Choose a modifier and a key.';
					return;
				}
				const chord = parts.join('+');
				try {
					xfconf.setShortcut(action, chord);
					draw();
					status.textContent = action + ' now uses ' + chord;
					close();
				} catch (error) {
					fail.textContent = error instanceof Error ? error.message : String(error);
				}
			},
			true
		);
		root.append(overlay);
		overlay.focus();
	};
	details.append(
		button('Edit', capture),
		button('Clear', () => {
			if (!selected) return;
			xfconf.setShortcut(selected, '');
			status.textContent = selected + ' disabled';
			draw();
		}),
		button('Reset to Defaults', () => {
			if (!confirm('Restore the default application shortcuts?')) return;
			xfconf.resetChannel('xfce4-keyboard-shortcuts');
			draw();
		})
	);
	application.append(table, details, status);
	const behavior = section('Behavior');
	behavior.append(
		create(
			'p',
			'vo-xfce-muted',
			'Keyboard repeat delay, repeat rate and accessibility features are managed by the host system and browser. The application shortcuts below work while vibeOS has keyboard focus.'
		)
	);
	const layout = section('Layout');
	layout.append(
		create('p', '', 'Browser language: ' + navigator.language),
		create(
			'p',
			'',
			'Keyboard layout is controlled by your operating system. Browser applications cannot change the active hardware layout.'
		)
	);
	root.append(
		notebook(
			[
				{ title: 'Behavior', content: behavior },
				{ title: 'Application Shortcuts', content: application },
				{ title: 'Layout', content: layout },
			],
			1
		)
	);
	draw();
	return root;
};
const displayPage = (): HTMLElement => {
	const root = create('div', 'vo-xfce-page-content');
	const general = section('Display');
	const resolution = create('div', 'vo-xfce-display-info');
	const refresh = () => {
		resolution.replaceChildren(
			create('p', '', 'Desktop resolution: ' + window.innerWidth + ' × ' + window.innerHeight),
			create('p', '', 'Screen resolution: ' + screen.width + ' × ' + screen.height),
			create('p', '', 'Pixel ratio: ' + window.devicePixelRatio.toFixed(2))
		);
	};
	refresh();
	general.append(resolution, button('Refresh', refresh));
	root.append(
		general,
		create(
			'p',
			'vo-xfce-muted',
			'Browser pages cannot change the host display resolution or refresh rate. Window geometry follows browser resizing.'
		)
	);
	return root;
};
const sessionPage = (api: DesktopAPI, addCleanup: (cleanup: () => void) => void): HTMLElement => {
	const root = create('div', 'vo-xfce-page-content');
	const general = section('Session and Startup');
	const toggle = create('label', 'vo-xfce-check');
	const input = create('input');
	input.type = 'checkbox';
	input.checked = readWelcomeOnBoot();
	input.addEventListener('change', () => saveWelcomeOnBoot(input.checked));
	toggle.append(input, create('span', '', 'Show Welcome screen at startup'));
	general.append(
		toggle,
		button('Open Welcome', () => openWelcome(api))
	);
	const onChange = () => {
		input.checked = readWelcomeOnBoot();
	};
	window.addEventListener('vibeos:welcome-changed', onChange);
	addCleanup(() => window.removeEventListener('vibeos:welcome-changed', onChange));
	root.append(general);
	return root;
};
const aboutPage = (): HTMLElement => {
	const root = create('div', 'vo-xfce-about');
	const heading = create('div', 'vo-xfce-about-heading');
	const image = create('img');
	image.src = iconUrl('categories/32/xfce4-settings.png');
	image.alt = '';
	heading.append(image, create('h2', '', 'About vibeOS'));
	root.append(heading);
	const system = section('System');
	const buildTime = typeof __VIBEOS_BUILD_TIME__ === 'number' && Number.isFinite(__VIBEOS_BUILD_TIME__) ? __VIBEOS_BUILD_TIME__ : 0;
	if (buildTime > 0) {
		const buildRow = create('p', 'vo-xfce-system-row', 'Build: ' + formatCompactBuildAge(buildTime));
		buildRow.title = new Date(buildTime).toLocaleString();
		system.append(buildRow);
		const timer = window.setInterval(() => {
			if (!buildRow.isConnected) {
				window.clearInterval(timer);
				return;
			}
			buildRow.textContent = 'Build: ' + formatCompactBuildAge(buildTime);
		}, 1000);
	}
	for (const text of [
		'Platform: ' + navigator.platform,
		'Browser: ' + navigator.userAgent,
		'Viewport: ' + window.innerWidth + ' × ' + window.innerHeight,
		'Screen: ' + screen.width + ' × ' + screen.height,
		'Logical processors: ' + (navigator.hardwareConcurrency || 'Not disclosed'),
	]) {
		system.append(create('p', 'vo-xfce-system-row', text));
	}
	const about = section('About');
	about.append(
		create(
			'p',
			'',
			'vibeOS is a browser-based operating environment using HTML, TypeScript and a worker-based JavaScript runtime. Its Settings Manager provides desktop configuration and keyboard shortcuts.'
		)
	);
	about.append(
		create(
			'p',
			'',
			'The current vibeOS desktop uses a DOM window manager and Docklike taskbar. Running native desktop applications inside a Linux guest is a separate development project.'
		)
	);
	const components = section('Components');
	const componentList = create('table', 'vo-xfce-shortcut-table');
	for (const [name, detail] of [
		['Window Manager', 'vibeOS window manager and appearance settings'],
		['Panel', 'Docklike-style grouped application taskbar'],
		['Terminal', 'vibeOS Terminal, xterm.js and Dusk PTYs'],
		['Filesystem', 'Persistent browser OPFS guest files'],
		['Settings', 'Persistent desktop configuration channels'],
	]) {
		const row = create('tr');
		row.append(create('th', '', name), create('td', '', detail));
		componentList.append(row);
	}
	components.append(componentList);
	const credits = section('Credits');
	credits.append(
		create(
			'p',
			'',
			'vibeOS Public Beta was originally created by Divide, Nathan M. and Ryan W., with help from the contributors acknowledged in vibeOS Settings.'
		)
	);
	credits.append(
		create(
			'p',
			'',
			'Xfce interface conventions and Settings Manager source are developed by the Xfce project and its contributors. The web implementation is separate from native Xfce.'
		)
	);
	const license = section('License');
	license.append(
		create(
			'p',
			'',
			'vibeOS includes components under their respective upstream licenses. Vendored notices live with those components. Visit the source links for Xfce licenses and contributions.'
		)
	);
	root.append(
		notebook(
			[
				{ title: 'System', content: system },
				{ title: 'About', content: about },
				{ title: 'Components', content: components },
				{ title: 'Credits', content: credits },
				{ title: 'License', content: license },
			],
			1
		)
	);
	const resources = create('div', 'vo-xfce-about-links');
	for (const [label, href] of [
		['Xfce Project', 'https://www.xfce.org/'],
		['Xfce Settings source', 'https://github.com/xfce-mirror/xfce4-settings'],
		['Xfconf source', 'https://github.com/xfce-mirror/xfconf'],
	]) {
		const anchor = create('a', '', label);
		anchor.href = href;
		anchor.target = '_blank';
		anchor.rel = 'noopener noreferrer';
		resources.append(anchor);
	}
	root.append(resources);
	return root;
};
const editorPage = (): HTMLElement => {
	const root = create('div', 'vo-xfce-editor');
	const channels = ['xsettings', 'xfwm4', 'xfce4-panel', 'xfdesktop', 'xfce4-keyboard-shortcuts'];
	const selector = create('nav', 'vo-xfce-editor-channels');
	const list = create('div', 'vo-xfce-editor-properties');
	let active = channels[0];
	const draw = (): void => {
		selector.replaceChildren();
		for (const channel of channels) {
			const item = button(
				channel,
				() => {
					active = channel;
					draw();
				},
				active === channel ? 'vo-selected' : ''
			);
			item.dataset.channel = channel;
			selector.append(item);
		}
		list.replaceChildren();
		const table = create('table', 'vo-xfce-shortcut-table');
		const header = create('tr');
		header.append(
			create('th', '', 'Property'),
			create('th', '', 'Type'),
			create('th', '', 'Value'),
			create('th', '', '')
		);
		table.append(header);
		for (const [path, current] of Object.entries(xfconf.getChannel(active as never)).sort(([a], [b]) =>
			a.localeCompare(b)
		)) {
			const row = create('tr');
			const type = typeof current;
			row.append(create('td', 'vo-xfce-path', path), create('td', '', type));
			const content = create('td');
			const update = () => {
				let changed: string | number | boolean;
				if (typeof current === 'boolean') changed = !current;
				else {
					const text = prompt('Set ' + active + ':' + path, String(current));
					if (text === null) return;
					changed = type === 'number' ? Number(text) : text;
				}
				try {
					set(active, path, changed);
					draw();
				} catch (error) {
					alert(error instanceof Error ? error.message : String(error));
				}
			};
			content.append(button(String(current), update, 'vo-xfce-value-button'));
			row.append(content);
			row.append(
				button('Reset', () => {
					xfconf.resetProperty(active as never, path);
					draw();
				})
			);
			table.append(row);
		}
		list.append(table);
	};
	root.append(selector, list);
	draw();
	return root;
};

export const openXfceSettings = (
	api: DesktopAPI,
	initial: XfceSettingsPage = 'manager',
	panelTab: PanelPreferencesTab = 'Display',
	panelId = 0
): void => {
	api.openWindow({
		title:
			initial === 'manager'
				? 'Settings'
				: (settingsItems.find((item) => item.id === initial)?.title ?? 'Settings'),
		appId: 'xfce-settings',
		icon: iconUrl('categories/24/xfce4-settings.png'),
		width: 650,
		height: 550,
		minWidth: 430,
		minHeight: 320,
		position: 'center',
		render(win: DesktopWindow) {
			const root = create('div', 'vo-xfce-settings');
			root.dataset.page = initial;
			const header = create('header', 'vo-xfce-header');
			const body = create('div', 'vo-xfce-body');
			const footer = create('footer', 'vo-xfce-footer');
			const cleanups: Array<() => void> = [];
			const close = button('Close', () => win.close());
			const back = button('All Settings', () => show('manager'), 'vo-xfce-back');
			header.append(back, create('h2', '', 'Settings'));
			footer.append(create('span', '', 'Configure your desktop'), close);
			root.append(header, body, footer);
			win.content.append(root);
			const show = (page: XfceSettingsPage): void => {
				for (const cleanup of cleanups.splice(0)) cleanup();
				body.replaceChildren();
				root.dataset.page = page;
				back.hidden = page === 'manager';
				const item = settingsItems.find((entry) => entry.id === page);
				const heading = header.querySelector('h2');
				if (heading) heading.textContent = item?.title ?? 'Settings';
				win.setTitle(item?.title ?? 'Settings');
				if (page === 'manager') {
					const search = create('input', 'vo-xfce-search');
					search.type = 'search';
					search.placeholder = 'Search settings';
					search.setAttribute('aria-label', 'Search settings');
					const grid = create('div', 'vo-xfce-settings-categories');
					const renderGrid = (): void => {
						grid.replaceChildren();
						const filter = search.value.trim().toLowerCase();
						for (const group of ['Personal', 'Hardware', 'System'] as const) {
							const matches = settingsItems.filter(
								(entry) =>
									entry.group === group &&
									(entry.title.toLowerCase().includes(filter) ||
										entry.description.toLowerCase().includes(filter))
							);
							if (!matches.length) continue;
							const section = create('section', 'vo-xfce-category');
							section.append(create('h3', '', group));
							const tiles = create('div', 'vo-xfce-tiles');
							for (const candidate of matches) {
								const tile = button(
									'',
									() => {
										if (candidate.id === 'mouse') {
											openMouseSettings(api);
											return;
										}
										show(candidate.id);
									},
									'vo-xfce-tile'
								);
								tile.title = candidate.description;
								tile.dataset.setting = candidate.id;
								const picture = create('img');
								picture.src = iconUrl(candidate.icon);
								picture.alt = '';
								tile.append(picture, create('span', '', candidate.title));
								tiles.append(tile);
							}
							section.append(tiles);
							grid.append(section);
						}
					};
					search.addEventListener('input', renderGrid);
					body.append(search, grid);
					renderGrid();
				} else {
					const view =
						page === 'appearance'
							? appearance((cleanup) => cleanups.push(cleanup), () => show('window-manager'))
							: page === 'desktop'
								? desktopPage(api)
								: page === 'panel'
									? panelPage(api, (cleanup) => cleanups.push(cleanup), panelTab, panelId)
									: page === 'window-manager'
										? windowManagerPage((cleanup) => cleanups.push(cleanup))
										: page === 'keyboard'
											? keyboardPage()
											: page === 'display'
												? displayPage()
												: page === 'editor'
													? editorPage()
													: page === 'session'
														? sessionPage(api, (cleanup) => cleanups.push(cleanup))
														: page === 'about'
															? aboutPage()
															: create('div');
					body.append(view);
				}
			};
			show(initial);
			return () => {
				for (const cleanup of cleanups.splice(0)) cleanup();
			};
		},
	});
};
