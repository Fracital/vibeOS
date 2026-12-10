// Appearance (xfce4-appearance-settings) and Window Manager Style (xfwm4-settings) pages.
// Widget order, labels and mnemonics follow xfce4-settings 4.20.5
// common/resources/appearance-dialog.glade with dialogs/appearance-settings/main.c, and
// xfwm4 4.20.0 settings-dialogs/xfwm4-dialog.glade with xfwm4-settings.c. The source map and
// remaining deviations are listed in docs/XFCE_APPEARANCE_SOURCE.md.
import { xfconf, xfwmThemeNames, validButtonLayout } from './xfconf';
import type { XfwmThemeName } from './xfconf';
import { assetUrl, iconUrl } from './types';
import { WINXP_ICON_THEME } from './winxpIcons';
import {
	fontFamilies,
	fontStyleName,
	fontStyleNames,
	formatFontName,
	gtkThemes,
	parseFontName,
	syncXfwmTheme,
} from './gtkTheme';
import { loadXfwmTheme, xfwmButtonImage, xfwmThemeOverrides, xfwmThemes } from './xfwmTheme';
import './appearanceSettings.css';

type Cleanup = (cleanup: () => void) => void;

const create = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
	const item = document.createElement(tag);
	if (className) item.className = className;
	if (text) item.textContent = text;
	return item;
};

// GTK mnemonics: "_x" underlines x and Alt+x activates the target widget.
interface Mnemonics {
	label(text: string, target: () => void, owner?: HTMLElement): HTMLElement;
	attach(root: HTMLElement): () => void;
}
const createMnemonics = (): Mnemonics => {
	const entries: Array<{ key: string; target: () => void; owner: HTMLElement }> = [];
	return {
		label(text, target, owner) {
			const span = create('span', 'vo-xfce-mnemonic-label');
			const index = text.indexOf('_');
			if (index < 0 || index === text.length - 1) {
				span.textContent = text;
				return span;
			}
			const key = text[index + 1].toLowerCase();
			span.append(text.slice(0, index), create('u', '', text[index + 1]), text.slice(index + 2));
			entries.push({ key, target, owner: owner ?? span });
			return span;
		},
		attach(root) {
			// Like a GTK toplevel, mnemonics work while the dialog window has focus, and only for
			// labels that are mapped (visible).
			// A modal font chooser in the same window takes the mnemonics over.
			const focused = (): boolean => {
				if (!root.isConnected || root.getClientRects().length === 0) return false;
				const modal = root.closest('.vo-window-content')?.querySelector(':scope > .vo-xfce-font-overlay');
				if (modal && modal !== root) return false;
				return root.contains(document.activeElement) || !!root.closest('.vo-window')?.classList.contains('vo-active');
			};
			const keydown = (event: KeyboardEvent): void => {
				if (!event.altKey || event.ctrlKey || event.metaKey || event.key.length !== 1 || !focused()) return;
				const key = event.key.toLowerCase();
				const entry = entries.find(
					(candidate) =>
						candidate.key === key && candidate.owner.isConnected && candidate.owner.getClientRects().length > 0
				);
				if (!entry) return;
				event.preventDefault();
				event.stopPropagation();
				entry.target();
			};
			document.addEventListener('keydown', keydown);
			root.classList.add('vo-xfce-mnemonics');
			const altDown = (event: KeyboardEvent): void => {
				root.classList.toggle('vo-xfce-mnemonics-visible', event.altKey && focused());
			};
			document.addEventListener('keydown', altDown);
			document.addEventListener('keyup', altDown);
			return () => {
				document.removeEventListener('keydown', keydown);
				document.removeEventListener('keydown', altDown);
				document.removeEventListener('keyup', altDown);
			};
		},
	};
};

// GtkNotebook with mnemonic tab labels, compatible with the other settings notebooks.
export const mnemonicNotebook = (
	pages: Array<{ title: string; content: HTMLElement }>,
	mnemonics: Mnemonics,
	initial = 0
): HTMLElement => {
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
			buttons[i].tabIndex = i === index ? 0 : -1;
		});
	};
	pages.forEach((page, index) => {
		const tab = create('button', 'vo-xfce-button vo-xfce-notebook-tab');
		tab.type = 'button';
		tab.setAttribute('role', 'tab');
		tab.append(
			mnemonics.label(page.title, () => {
				show(index);
				tab.focus();
			})
		);
		tab.addEventListener('click', () => show(index));
		tab.addEventListener('keydown', (event) => {
			if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
			event.preventDefault();
			const next = (index + (event.key === 'ArrowRight' ? 1 : -1) + pages.length) % pages.length;
			show(next);
			buttons[next].focus();
		});
		page.content.setAttribute('role', 'tabpanel');
		buttons.push(tab);
		tabs.append(tab);
		panels.append(page.content);
	});
	root.append(tabs, panels);
	show(Math.min(initial, pages.length - 1));
	return root;
};

// GtkFrame with a (bold) label, rendered like the other settings sections.
const frame = (label: string, mnemonics: Mnemonics, target?: () => void, bold = false): { root: HTMLElement; body: HTMLElement } => {
	const root = create('section', 'vo-xfce-frame');
	const heading = create('h3', 'vo-xfce-frame-label' + (bold ? ' vo-xfce-frame-bold' : ''));
	heading.append(mnemonics.label(label, target ?? (() => {}), root));
	const body = create('div', 'vo-xfce-frame-body');
	root.append(heading, body);
	return { root, body };
};
const unsupported = (reason: string): HTMLElement => {
	const note = create('span', 'vo-xfce-unsupported', 'Not supported in the browser');
	note.title = reason;
	note.setAttribute('role', 'note');
	return note;
};
const check = (
	label: string,
	mnemonics: Mnemonics,
	tooltip: string,
	read: () => boolean,
	write: (value: boolean) => void
): { root: HTMLElement; input: HTMLInputElement; sync(): void } => {
	const root = create('label', 'vo-xfce-check vo-xfce-gtk-check');
	root.title = tooltip;
	const input = create('input');
	input.type = 'checkbox';
	const sync = (): void => {
		input.checked = read();
	};
	input.addEventListener('change', () => write(input.checked));
	root.append(input, mnemonics.label(label, () => input.click(), root));
	sync();
	return { root, input, sync };
};
const combo = (options: Array<{ label: string; value: string }>, tooltip: string): HTMLSelectElement => {
	const select = create('select', 'vo-xfce-select');
	select.title = tooltip;
	for (const option of options) {
		const item = create('option', '', option.label);
		item.value = option.value;
		select.append(item);
	}
	return select;
};
const fontLabel = (value: string): string => {
	const font = parseFontName(value);
	const style = fontStyleName(font);
	return `${font.family}${style === 'Regular' ? '' : ' ' + style}  ${font.size}`;
};

// GtkFontChooserDialog: search, face list, preview, size, Cancel and Select.
const chooseFont = (anchor: HTMLElement, title: string, current: string, done: (value: string) => void): void => {
	const host = anchor.closest<HTMLElement>('.vo-window-content') ?? document.body;
	const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
	const overlay = create('div', 'vo-xfce-font-overlay');
	const dialog = create('div', 'vo-xfce-font-dialog');
	dialog.setAttribute('role', 'dialog');
	dialog.setAttribute('aria-modal', 'true');
	dialog.setAttribute('aria-label', title);
	const mnemonics = createMnemonics();
	const font = parseFontName(current);
	let family = font.family;
	let style = fontStyleName(font);
	let size = font.size;
	const heading = create('h3', 'vo-xfce-font-title', title);
	const search = create('input', 'vo-xfce-search vo-xfce-font-search');
	search.type = 'search';
	search.placeholder = 'Search font name';
	search.setAttribute('aria-label', 'Search font name');
	const list = create('div', 'vo-xfce-font-list');
	list.setAttribute('role', 'listbox');
	list.tabIndex = 0;
	list.setAttribute('aria-label', 'Font family');
	const preview = create('input', 'vo-xfce-font-preview');
	preview.value = 'The quick brown fox jumps over the lazy dog.';
	preview.setAttribute('aria-label', 'Preview text');
	const sizeRow = create('div', 'vo-xfce-font-size');
	const sizeRange = create('input');
	sizeRange.type = 'range';
	sizeRange.min = '6';
	sizeRange.max = '72';
	sizeRange.setAttribute('aria-label', 'Font size');
	const sizeSpin = create('input', 'vo-xfce-spin');
	sizeSpin.type = 'number';
	sizeSpin.min = '6';
	sizeSpin.max = '72';
	sizeSpin.setAttribute('aria-label', 'Font size');
	sizeRow.append(sizeRange, sizeSpin);
	const actions = create('div', 'vo-xfce-dialog-actions');
	const cancel = create('button', 'vo-xfce-button');
	cancel.type = 'button';
	const select = create('button', 'vo-xfce-button vo-xfce-suggested');
	select.type = 'button';
	cancel.append(mnemonics.label('_Cancel', () => cancel.click()));
	select.append(mnemonics.label('_Select', () => select.click()));
	actions.append(cancel, select);
	dialog.append(heading, search, list, preview, sizeRow, actions);
	overlay.append(dialog);
	host.append(overlay);
	const faces = fontFamilies.flatMap((name) => fontStyleNames.map((face) => ({ family: name, style: face })));
	const render = (): void => {
		const filter = search.value.trim().toLowerCase();
		list.replaceChildren();
		for (const face of faces) {
			const label = `${face.family} ${face.style}`;
			if (filter && !label.toLowerCase().includes(filter)) continue;
			const row = create('div', 'vo-xfce-font-face');
			row.setAttribute('role', 'option');
			row.dataset.family = face.family;
			row.dataset.style = face.style;
			const parsed = parseFontName(formatFontName(face.family, face.style, 10));
			row.append(create('span', '', label));
			row.style.fontFamily = parsed.cssFamily;
			row.style.fontWeight = String(parsed.weight);
			row.style.fontStyle = parsed.italic ? 'italic' : 'normal';
			const selected = face.family === family && face.style === style;
			row.setAttribute('aria-selected', String(selected));
			row.classList.toggle('vo-selected', selected);
			row.addEventListener('click', () => {
				family = face.family;
				style = face.style;
				update();
			});
			row.addEventListener('dblclick', () => select.click());
			list.append(row);
		}
	};
	const update = (): void => {
		const parsed = parseFontName(formatFontName(family, style, size));
		preview.style.fontFamily = parsed.cssFamily;
		preview.style.fontWeight = String(parsed.weight);
		preview.style.fontStyle = parsed.italic ? 'italic' : 'normal';
		preview.style.fontSize = Math.round(size * 1.33) + 'px';
		sizeRange.value = String(size);
		sizeSpin.value = String(size);
		render();
		list.querySelector<HTMLElement>('.vo-selected')?.scrollIntoView({ block: 'nearest' });
	};
	const close = (value: string | null): void => {
		detach();
		overlay.remove();
		previous?.focus();
		if (value) done(value);
	};
	sizeRange.addEventListener('input', () => {
		size = Number(sizeRange.value);
		update();
	});
	sizeSpin.addEventListener('change', () => {
		const next = Math.round(Number(sizeSpin.value));
		if (Number.isFinite(next)) size = Math.max(6, Math.min(72, next));
		update();
	});
	search.addEventListener('input', render);
	list.addEventListener('keydown', (event) => {
		if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
		event.preventDefault();
		const rows = [...list.querySelectorAll<HTMLElement>('.vo-xfce-font-face')];
		const index = rows.findIndex((row) => row.classList.contains('vo-selected'));
		const next = rows[Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))];
		if (!next) return;
		family = next.dataset.family ?? family;
		style = next.dataset.style ?? style;
		update();
	});
	cancel.addEventListener('click', () => close(null));
	select.addEventListener('click', () => close(formatFontName(family, style, size)));
	overlay.addEventListener('keydown', (event) => {
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			close(null);
		} else if (event.key === 'Enter' && event.target !== cancel) {
			event.preventDefault();
			select.click();
		}
	});
	const detach = mnemonics.attach(overlay);
	update();
	search.focus();
};
const fontButton = (title: string, tooltip: string, read: () => string, write: (value: string) => void) => {
	const button = create('button', 'vo-xfce-button vo-xfce-font-button');
	button.type = 'button';
	button.title = tooltip;
	const sync = (): void => {
		const value = read();
		const font = parseFontName(value);
		button.textContent = fontLabel(value);
		button.style.fontFamily = font.cssFamily;
		button.style.fontWeight = String(font.weight);
		button.style.fontStyle = font.italic ? 'italic' : 'normal';
	};
	button.addEventListener('click', () => chooseFont(button, title, read(), write));
	sync();
	return { button, sync };
};

// GtkTreeView with a single selection. "activate" lists apply on click or Enter (row-activated,
// activate-on-single-click); "select" lists apply whenever the selection changes.
interface ThemeRow {
	name: string;
	markup: HTMLElement;
	preview?: HTMLElement;
	tooltip?: string;
}
const themeList = (
	label: string,
	rows: ThemeRow[],
	mode: 'activate' | 'select',
	current: () => string,
	apply: (name: string) => void
) => {
	const list = create('div', 'vo-xfce-theme-list');
	list.setAttribute('role', 'listbox');
	list.setAttribute('aria-label', label);
	list.tabIndex = 0;
	let cursor = 0;
	const items = rows.map((row, index) => {
		const item = create('div', 'vo-xfce-theme-row');
		item.setAttribute('role', 'option');
		item.dataset.theme = row.name;
		item.id = `vo-theme-${label.replace(/\W+/g, '-').toLowerCase()}-${index}-${Math.random().toString(36).slice(2, 7)}`;
		if (row.tooltip) item.title = row.tooltip;
		if (row.preview) item.append(row.preview);
		item.append(row.markup);
		item.addEventListener('click', () => {
			move(index);
			apply(row.name);
		});
		list.append(item);
		return item;
	});
	const paint = (): void => {
		items.forEach((item, i) => {
			item.classList.toggle('vo-selected', i === cursor);
			item.setAttribute('aria-selected', String(i === cursor));
		});
		if (items[cursor]) list.setAttribute('aria-activedescendant', items[cursor].id);
	};
	const move = (index: number): void => {
		cursor = Math.max(0, Math.min(items.length - 1, index));
		paint();
		items[cursor]?.scrollIntoView({ block: 'nearest' });
	};
	list.addEventListener('keydown', (event) => {
		const steps: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 5, PageUp: -5 };
		if (event.key in steps || event.key === 'Home' || event.key === 'End') {
			event.preventDefault();
			move(event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : cursor + steps[event.key]);
			if (mode === 'select') apply(rows[cursor].name);
		} else if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			apply(rows[cursor].name);
		}
	});
	const sync = (): void => {
		const index = rows.findIndex((row) => row.name === current());
		if (index >= 0) cursor = index;
		paint();
	};
	sync();
	return { list, sync, focus: () => list.focus() };
};
const themeMarkup = (name: string, detail: string): HTMLElement => {
	const text = create('span', 'vo-xfce-theme-markup');
	text.append(create('b', '', name), create('small', '', detail));
	return text;
};

export const appearancePage = (addCleanup: Cleanup, openWindowManager?: () => void): HTMLElement => {
	const root = create('div', 'vo-xfce-page-content vo-xfce-appearance');
	const mnemonics = createMnemonics();
	const syncs: Array<() => void> = [];

	// Style: GTK theme list, Add, and "Set matching Xfwm4 theme".
	const style = create('div', 'vo-xfce-tab-page vo-xfce-style-page');
	const gtk = themeList(
		'Style',
		gtkThemes.map((theme) => {
			const preview = create('span', 'vo-xfce-theme-preview-cell');
			if (theme.preview) {
				const image = create('img');
				image.src = assetUrl(theme.preview);
				image.alt = '';
				preview.append(image);
			} else {
				preview.classList.add('vo-xfce-theme-swatch');
				for (const color of theme.swatch) {
					const chip = create('span');
					chip.style.background = color;
					preview.append(chip);
				}
			}
			return { name: theme.name, markup: themeMarkup(theme.name, theme.components), preview, tooltip: theme.comment };
		}),
		'activate',
		() => xfconf.getProperty('xsettings', '/Net/ThemeName'),
		(name) => {
			xfconf.setProperty('xsettings', '/Net/ThemeName', name);
			syncXfwmTheme(name);
		}
	);
	syncs.push(gtk.sync);
	const addRow = create('div', 'vo-xfce-button-row');
	const addTheme = create('button', 'vo-xfce-button');
	addTheme.type = 'button';
	addTheme.disabled = true;
	addTheme.append(mnemonics.label('_Add', () => addTheme.click(), style));
	addRow.append(addTheme, unsupported('Installing theme archives needs a writable theme directory; vibeOS themes are bundled with the site.'));
	const syncRow = create('div', 'vo-xfce-sync-row');
	const syncLabel = create('span', 'vo-xfce-sync-label');
	const link = create('a', '', 'Xfwm4 theme');
	link.href = '#';
	link.addEventListener('click', (event) => {
		event.preventDefault();
		openWindowManager?.();
	});
	syncLabel.append('Set matching ', link, ' if there is one');
	const syncSwitch = create('input', 'vo-xfce-switch');
	syncSwitch.type = 'checkbox';
	syncSwitch.setAttribute('role', 'switch');
	syncSwitch.setAttribute('aria-label', 'Set matching Xfwm4 theme if there is one');
	const readSync = (): void => {
		syncSwitch.checked = xfconf.getProperty('xsettings', '/Xfce/SyncThemes');
	};
	syncSwitch.addEventListener('change', () => {
		xfconf.setProperty('xsettings', '/Xfce/SyncThemes', syncSwitch.checked);
		// cb_xfwm4_sync_switch_toggled: on applies the matching theme, off restores Default.
		if (syncSwitch.checked) syncXfwmTheme(xfconf.getProperty('xsettings', '/Net/ThemeName'));
		else xfconf.setProperty('xfwm4', '/general/theme', 'Default');
	});
	readSync();
	syncs.push(readSync);
	syncRow.append(syncLabel, syncSwitch);
	style.append(gtk.list, addRow, syncRow);

	// Icons: installed icon themes.
	const icons = create('div', 'vo-xfce-tab-page vo-xfce-icons-page');
	const iconPreview = (paths: readonly string[]): HTMLElement => {
		// preview_icons in main.c: folder, go-down, audio-volume-high, web-browser in a 2x2 grid.
		const preview = create('span', 'vo-xfce-theme-preview-cell vo-xfce-icon-preview');
		for (const path of paths) {
			const image = create('img');
			image.src = assetUrl(path);
			image.alt = '';
			preview.append(image);
		}
		return preview;
	};
	const iconList = themeList(
		'Icons',
		[
			{
				name: 'Tango',
				markup: themeMarkup('Tango', 'Tango Desktop Project icons'),
				preview: iconPreview([
					'/tango/places/16/folder.png',
					'/tango/actions/16/go-down.png',
					'/tango/status/16/audio-volume-high.png',
					'/tango/apps/16/internet-web-browser.png',
				]),
			},
			{
				name: WINXP_ICON_THEME,
				markup: themeMarkup(WINXP_ICON_THEME, 'Windows XP Luna high-resolution icons'),
				preview: iconPreview([
					'/icons/windows-xp/folder.png',
					'/icons/windows-xp/go-down.png',
					'/icons/windows-xp/audio-volume-high.png',
					'/icons/windows-xp/web-browser.png',
				]),
			},
		],
		'activate',
		() => xfconf.getProperty('xsettings', '/Net/IconThemeName'),
		(name) => xfconf.setProperty('xsettings', '/Net/IconThemeName', name)
	);
	syncs.push(iconList.sync);
	const iconAddRow = create('div', 'vo-xfce-button-row');
	const addIcons = create('button', 'vo-xfce-button');
	addIcons.type = 'button';
	addIcons.disabled = true;
	addIcons.append(mnemonics.label('_Add', () => addIcons.click(), icons));
	iconAddRow.append(addIcons, unsupported('Icon themes are bundled with the site.'));
	icons.append(iconList.list, iconAddRow);

	// Fonts: default and monospace fonts, rendering and DPI.
	const fonts = create('div', 'vo-xfce-tab-page vo-xfce-fonts-page');
	const uiFont = fontButton(
		'Select a default font',
		'This font will be used as the default font used when drawing user interface text',
		() => xfconf.getProperty('xsettings', '/Gtk/FontName'),
		(value) => xfconf.setProperty('xsettings', '/Gtk/FontName', value)
	);
	syncs.push(uiFont.sync);
	const uiFrame = frame('Default Fon_t', mnemonics, () => uiFont.button.focus());
	uiFrame.body.append(uiFont.button);
	const monoFont = fontButton(
		'Select a default monospace font',
		'This font will be used as the default monospace font, for example by terminal emulators.',
		() => xfconf.getProperty('xsettings', '/Gtk/MonospaceFontName'),
		(value) => xfconf.setProperty('xsettings', '/Gtk/MonospaceFontName', value)
	);
	syncs.push(monoFont.sync);
	const monoFrame = frame('Default _Monospace Font', mnemonics, () => monoFont.button.focus());
	monoFrame.body.append(monoFont.button);
	const rendering = frame('Rendering', mnemonics);
	const antialias = check(
		'_Enable anti-aliasing',
		mnemonics,
		'Anti-aliasing, or font smoothing, can improve the look of text on the screen',
		() => xfconf.getProperty('xsettings', '/Xft/Antialias') === 1,
		(value) => xfconf.setProperty('xsettings', '/Xft/Antialias', value ? 1 : 0)
	);
	const syncAntialias = (): void => {
		const value = xfconf.getProperty('xsettings', '/Xft/Antialias');
		antialias.input.checked = value === 1;
		// -1 means "not set": GTK shows the check button as inconsistent.
		antialias.input.indeterminate = value === -1;
	};
	syncs.push(syncAntialias);
	const antialiasRow = create('div', 'vo-xfce-row');
	antialiasRow.append(
		antialias.root,
		unsupported('Browsers only expose font smoothing control on macOS; elsewhere the system setting is used.')
	);
	const grid = create('div', 'vo-xfce-grid');
	const hinting = combo(
		[
			{ label: 'None', value: 'hintnone' },
			{ label: 'Slight', value: 'hintslight' },
			{ label: 'Medium', value: 'hintmedium' },
			{ label: 'Full', value: 'hintfull' },
		],
		'Many fonts contain information that provides extra hints as to how best draw the font; pick whichever looks best according to personal preference'
	);
	hinting.addEventListener('change', () => {
		const next = hinting.value as 'hintnone' | 'hintslight' | 'hintmedium' | 'hintfull';
		xfconf.setProperty('xsettings', '/Xft/HintStyle', next);
		// cb_hinting_style_combo_changed also updates /Xft/Hinting.
		xfconf.setProperty('xsettings', '/Xft/Hinting', next === 'hintnone' ? 0 : 1);
	});
	syncs.push(() => {
		hinting.value = xfconf.getProperty('xsettings', '/Xft/HintStyle');
	});
	const rgba = combo(
		[
			{ label: 'None', value: 'none' },
			{ label: 'RGB', value: 'rgb' },
			{ label: 'BGR', value: 'bgr' },
			{ label: 'Vertical RGB', value: 'vrgb' },
			{ label: 'Vertical BGR', value: 'vbgr' },
		],
		'Font quality on a TFT or LCD screen can be greatly improved by choosing the correct sub-pixel order of the screen'
	);
	rgba.addEventListener('change', () =>
		xfconf.setProperty('xsettings', '/Xft/RGBA', rgba.value as 'none' | 'rgb' | 'bgr' | 'vrgb' | 'vbgr')
	);
	syncs.push(() => {
		rgba.value = xfconf.getProperty('xsettings', '/Xft/RGBA');
	});
	const hintingLabel = create('label', 'vo-xfce-grid-label');
	hintingLabel.append(mnemonics.label('Hintin_g:', () => hinting.focus(), rendering.root));
	const rgbaLabel = create('label', 'vo-xfce-grid-label');
	rgbaLabel.append(mnemonics.label('Sub-_pixel order:', () => rgba.focus(), rendering.root));
	grid.append(
		hintingLabel,
		hinting,
		unsupported('Browsers apply the operating system font hinting; pages cannot change it.'),
		rgbaLabel,
		rgba,
		unsupported('Browsers apply the operating system sub-pixel layout; pages cannot change it.')
	);
	rendering.body.append(antialiasRow, grid);
	const dpiFrame = frame('DPI', mnemonics);
	const dpiCheck = create('input');
	dpiCheck.type = 'checkbox';
	const dpiSpin = create('input', 'vo-xfce-spin');
	dpiSpin.type = 'number';
	dpiSpin.min = '48';
	dpiSpin.max = '1000';
	dpiSpin.step = '1';
	dpiSpin.setAttribute('aria-label', 'DPI');
	const dpiLabel = create('label', 'vo-xfce-check vo-xfce-gtk-check');
	dpiLabel.title = 'Override the detected monitor resolution if fonts look too large or too small';
	dpiLabel.append(dpiCheck, mnemonics.label('Custom _DPI setting:', () => dpiCheck.click(), dpiFrame.root));
	const syncDpi = (): void => {
		const dpi = xfconf.getProperty('xsettings', '/Xft/DPI');
		const last = xfconf.getProperty('xsettings', '/Xfce/LastCustomDPI');
		dpiCheck.checked = dpi >= 0;
		dpiSpin.disabled = !dpiCheck.checked;
		// CSS pixels are defined at 96 per inch, which stands in for compute_xsettings_dpi.
		dpiSpin.value = String(dpi > 0 ? dpi : last > 0 ? last : 96);
	};
	syncs.push(syncDpi);
	dpiCheck.addEventListener('change', () => {
		if (dpiCheck.checked) {
			const last = xfconf.getProperty('xsettings', '/Xfce/LastCustomDPI');
			xfconf.setProperty('xsettings', '/Xft/DPI', last > 0 ? last : 96);
		} else {
			xfconf.setProperty('xsettings', '/Xfce/LastCustomDPI', Math.max(48, Math.min(1000, Number(dpiSpin.value) || 96)));
			xfconf.setProperty('xsettings', '/Xft/DPI', -1);
		}
	});
	dpiSpin.addEventListener('change', () => {
		const dpi = Math.max(48, Math.min(1000, Math.round(Number(dpiSpin.value) || 96)));
		if (dpiCheck.checked) xfconf.setProperty('xsettings', '/Xfce/LastCustomDPI', dpi);
		xfconf.setProperty('xsettings', '/Xft/DPI', dpi);
	});
	const dpiRow = create('div', 'vo-xfce-row');
	dpiRow.append(dpiLabel, dpiSpin, create('span', '', 'DPI'));
	dpiFrame.body.append(dpiRow);
	fonts.append(uiFrame.root, monoFrame.root, rendering.root, dpiFrame.root);

	// Settings: menus and buttons, event sounds, window scaling.
	const settings = create('div', 'vo-xfce-tab-page vo-xfce-misc-page');
	const menus = frame('Menus and Buttons', mnemonics);
	const bool = (
		label: string,
		tooltip: string,
		path:
			| '/Gtk/ButtonImages'
			| '/Gtk/MenuImages'
			| '/Gtk/CanChangeAccels'
			| '/Gtk/DialogsUseHeader'
			| '/Net/EnableEventSounds'
			| '/Net/EnableInputFeedbackSounds',
		reason = ''
	): { root: HTMLElement; input: HTMLInputElement } => {
		const item = check(label, mnemonics, tooltip, () => xfconf.getProperty('xsettings', path), (value) =>
			xfconf.setProperty('xsettings', path, value)
		);
		syncs.push(item.sync);
		if (!reason) return item;
		const row = create('div', 'vo-xfce-row');
		row.append(item.root, unsupported(reason));
		return { root: row, input: item.input };
	};
	menus.body.append(
		bool('Show images on _buttons', 'Specify whether icons should be displayed next to text in buttons', '/Gtk/ButtonImages').root,
		bool('Show images in _menus', 'Specify whether icons should be displayed next to items in menus', '/Gtk/MenuImages').root,
		bool(
			'Enable e_ditable accelerators',
			'If selected, keyboard shortcuts for menu items can be changed by hovering the mouse over the menu item and pressing the new key combination for the shortcut',
			'/Gtk/CanChangeAccels',
			'vibeOS menus have no GTK accelerators; use the Keyboard settings to change shortcuts.'
		).root,
		bool(
			'Enable header bars in dialo_gs',
			"Defines whether GTK dialogs may place widgets such as buttons in the dialog's header bar. Implies in Client Side Decoration. Only affects newly opened dialogs.",
			'/Gtk/DialogsUseHeader',
			'vibeOS dialogs are HTML windows without client side decorations.'
		).root
	);
	const sounds = frame('Event sounds', mnemonics);
	const eventSounds = bool(
		'Enable _event sounds',
		'Enable or disable event sounds globally (requires "Canberra" support)',
		'/Net/EnableEventSounds',
		'vibeOS plays no desktop event sounds.'
	);
	const feedback = bool(
		'Enable input feedbac_k sounds',
		'Specify whether mouse clicks and other user input will cause event sounds to play',
		'/Net/EnableInputFeedbackSounds',
		'vibeOS plays no desktop event sounds.'
	);
	const syncFeedback = (): void => {
		feedback.input.disabled = !xfconf.getProperty('xsettings', '/Net/EnableEventSounds');
	};
	syncs.push(syncFeedback);
	sounds.body.append(eventSounds.root, feedback.root);
	const scaling = combo(
		[
			{ label: '1x (no scaling)', value: '1' },
			{ label: '2x', value: '2' },
		],
		'Adjust the system-wide display scaling'
	);
	scaling.addEventListener('change', () =>
		xfconf.setProperty('xsettings', '/Gdk/WindowScalingFactor', scaling.value === '2' ? 2 : 1)
	);
	syncs.push(() => {
		scaling.value = String(xfconf.getProperty('xsettings', '/Gdk/WindowScalingFactor'));
	});
	const scalingFrame = frame('_Window Scaling', mnemonics, () => scaling.focus());
	scalingFrame.body.append(scaling);
	settings.append(menus.root, sounds.root, scalingFrame.root);

	root.append(
		mnemonicNotebook(
			[
				{ title: 'St_yle', content: style },
				{ title: '_Icons', content: icons },
				{ title: '_Fonts', content: fonts },
				{ title: 'Setti_ngs', content: settings },
			],
			mnemonics
		)
	);
	addCleanup(mnemonics.attach(root));
	const refresh = (): void => {
		for (const sync of syncs) sync();
	};
	addCleanup(
		xfconf.subscribe((change) => {
			if (change.channel === 'xsettings') refresh();
		})
	);
	refresh();
	return root;
};

// xfwm4-settings Style tab: theme list, title font, title alignment and button layout.
const layoutButtons: Array<{ key: string; label: string; button: 'menu' | 'stick' | 'shade' | 'hide' | 'maximize' | 'close'; fallback: string }> = [
	{ key: 'O', label: 'Menu', button: 'menu', fallback: 'apps/24/preferences-system-windows.png' },
	{ key: 'T', label: 'Stick', button: 'stick', fallback: 'emblems/16/emblem-favorite.png' },
	{ key: 'S', label: 'Shade', button: 'shade', fallback: 'actions/16/go-up.png' },
	{ key: 'H', label: 'Minimize', button: 'hide', fallback: 'window/min_idle.png' },
	{ key: 'M', label: 'Maximize', button: 'maximize', fallback: 'window/max_idle.png' },
	{ key: 'C', label: 'Close', button: 'close', fallback: 'window/close_idle.png' },
];

export const xfwmStylePage = (addCleanup: Cleanup, mnemonics: Mnemonics): HTMLElement => {
	const root = create('div', 'vo-xfce-tab-page vo-xfwm-style-page');
	const themeFrame = frame('The_me', mnemonics, () => themes.focus(), true);
	const header = create('div', 'vo-xfce-theme-column-header', 'Theme');
	const themes = themeList(
		'Theme',
		xfwmThemes.map((theme) => ({ name: theme.name, markup: create('span', 'vo-xfce-theme-markup', theme.name) })),
		'select',
		() => xfconf.getProperty('xfwm4', '/general/theme'),
		(name) => {
			if ((xfwmThemeNames as readonly string[]).includes(name))
				xfconf.setProperty('xfwm4', '/general/theme', name as XfwmThemeName);
		}
	);
	themeFrame.body.append(header, themes.list);
	const side = create('div', 'vo-xfwm-style-side');
	const titleFont = fontButton(
		'Select a font',
		'Title font',
		() => xfconf.getProperty('xfwm4', '/general/title_font'),
		(value) => xfconf.setProperty('xfwm4', '/general/title_font', value)
	);
	const fontFrame = frame('Title fon_t', mnemonics, () => titleFont.button.focus(), true);
	fontFrame.body.append(titleFont.button);
	const alignField = create('div', 'vo-xfce-field vo-xfwm-align-field');
	const alignCaption = create('div', 'vo-xfce-field-caption');
	const alignSelect = combo(
		[
			{ label: 'Left', value: 'left' },
			{ label: 'Center', value: 'center' },
			{ label: 'Right', value: 'right' },
		],
		'Title alignment'
	);
	alignSelect.setAttribute('aria-label', 'Title alignment');
	alignSelect.addEventListener('change', () =>
		xfconf.setProperty('xfwm4', '/general/title_alignment', alignSelect.value as 'left' | 'center' | 'right')
	);
	const alignFrame = frame('Title _alignment', mnemonics, () => alignSelect.focus(), true);
	// Kept as a field row so the caption doubles as the accessible name of the combo box.
	const caption = create('strong', 'vo-xfce-visually-hidden', 'Title alignment');
	alignCaption.append(caption);
	const alignControl = create('div', 'vo-xfce-field-control');
	alignControl.append(alignSelect);
	alignField.append(alignCaption, alignControl);
	alignFrame.body.append(alignField);
	const layoutFrame = frame('Button layout', mnemonics, undefined, true);
	const hint = create('p', 'vo-xfce-muted', 'Click and drag the buttons to change the layout');
	const activeBox = create('div', 'vo-xfwm-layout-box');
	activeBox.dataset.box = 'active';
	activeBox.setAttribute('role', 'list');
	activeBox.setAttribute('aria-label', 'Active');
	const hiddenBox = create('div', 'vo-xfwm-layout-box');
	hiddenBox.dataset.box = 'hidden';
	hiddenBox.setAttribute('role', 'list');
	hiddenBox.setAttribute('aria-label', 'Hidden');
	const activeFieldset = create('fieldset', 'vo-xfwm-layout-frame');
	activeFieldset.append(create('legend', '', 'Active'), activeBox);
	const hiddenFieldset = create('fieldset', 'vo-xfwm-layout-frame');
	hiddenFieldset.append(create('legend', '', 'Hidden'), hiddenBox);
	layoutFrame.body.append(hint, activeFieldset, hiddenFieldset);
	side.append(fontFrame.root, alignFrame.root, layoutFrame.root);
	root.append(themeFrame.root, side);

	const titleButton = create('button', 'vo-xfce-button vo-xfwm-layout-title', 'Title');
	titleButton.type = 'button';
	titleButton.dataset.key = '|';
	titleButton.title = 'The window title cannot be removed';
	const buttons = new Map<string, HTMLButtonElement>([['|', titleButton]]);
	for (const entry of layoutButtons) {
		const item = create('button', 'vo-xfce-button vo-xfwm-layout-button');
		item.type = 'button';
		item.dataset.key = entry.key;
		item.title = entry.label;
		item.setAttribute('aria-label', entry.label);
		item.append(create('img'));
		buttons.set(entry.key, item);
	}
	const paintIcons = async (): Promise<void> => {
		const theme = await loadXfwmTheme(xfconf.getProperty('xfwm4', '/general/theme'));
		for (const entry of layoutButtons) {
			const image = buttons.get(entry.key)?.querySelector('img');
			if (!image) continue;
			image.src = xfwmButtonImage(theme, entry.button) ?? iconUrl(entry.fallback);
			image.alt = '';
		}
	};
	const save = (): void => {
		const value = [...activeBox.children].map((node) => (node as HTMLElement).dataset.key ?? '').join('');
		if (validButtonLayout(value)) xfconf.setProperty('xfwm4', '/general/button_layout', value);
	};
	// xfwm_settings_button_layout_property_changed: rebuild both boxes from the property.
	const renderLayout = (): void => {
		const value = xfconf.getProperty('xfwm4', '/general/button_layout');
		activeBox.replaceChildren(...[...value].map((key) => buttons.get(key)).filter((node): node is HTMLButtonElement => !!node));
		hiddenBox.replaceChildren(
			...layoutButtons.filter((entry) => !value.includes(entry.key)).map((entry) => buttons.get(entry.key)!)
		);
		titleButton.style.textAlign = xfconf.getProperty('xfwm4', '/general/title_alignment');
	};

	// Pointer dragging between and within the boxes, with an insertion indicator.
	const indicator = create('span', 'vo-xfwm-layout-indicator');
	const dropIndex = (x: number, dragged: HTMLElement): number => {
		const others = [...activeBox.children].filter((node) => node !== dragged && node !== indicator);
		const index = others.findIndex((node) => {
			const bounds = node.getBoundingClientRect();
			return x < bounds.left + bounds.width / 2;
		});
		return index < 0 ? others.length : index;
	};
	const over = (box: HTMLElement, x: number, y: number): boolean => {
		const bounds = (box.parentElement ?? box).getBoundingClientRect();
		return x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
	};
	const startDrag = (event: PointerEvent): void => {
		const target = event.currentTarget as HTMLButtonElement;
		if (event.button !== 0 || activeFieldset.disabled) return;
		event.preventDefault();
		target.setPointerCapture(event.pointerId);
		const startX = event.clientX;
		const startY = event.clientY;
		let dragging = false;
		const move = (current: PointerEvent): void => {
			if (!dragging && Math.hypot(current.clientX - startX, current.clientY - startY) < 4) return;
			dragging = true;
			target.classList.add('vo-dragging');
			target.style.transform = `translate(${current.clientX - startX}px, ${current.clientY - startY}px)`;
			if (over(activeBox, current.clientX, current.clientY)) {
				const others = [...activeBox.children].filter((node) => node !== target && node !== indicator);
				const index = dropIndex(current.clientX, target);
				activeBox.insertBefore(indicator, others[index] ?? null);
			} else indicator.remove();
		};
		const stop = (current: PointerEvent): void => {
			target.removeEventListener('pointermove', move);
			target.removeEventListener('pointerup', stop);
			target.removeEventListener('pointercancel', stop);
			target.classList.remove('vo-dragging');
			target.style.transform = '';
			indicator.remove();
			if (!dragging || current.type === 'pointercancel') return;
			if (over(activeBox, current.clientX, current.clientY)) {
				const others = [...activeBox.children].filter((node) => node !== target);
				activeBox.insertBefore(target, others[dropIndex(current.clientX, target)] ?? null);
				save();
			} else if (over(hiddenBox, current.clientX, current.clientY) && target !== titleButton) {
				hiddenBox.append(target);
				save();
			}
			target.focus();
		};
		target.addEventListener('pointermove', move);
		target.addEventListener('pointerup', stop);
		target.addEventListener('pointercancel', stop);
	};
	// Keyboard alternative (vibeOS addition): Ctrl+Left/Right reorders, Delete hides, Enter shows.
	const keyMove = (event: KeyboardEvent): void => {
		const target = event.currentTarget as HTMLButtonElement;
		if (activeFieldset.disabled) return;
		const inActive = target.parentElement === activeBox;
		if (inActive && event.ctrlKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
			event.preventDefault();
			const sibling = event.key === 'ArrowLeft' ? target.previousElementSibling : target.nextElementSibling?.nextElementSibling ?? null;
			if (event.key === 'ArrowLeft' && !sibling) return;
			activeBox.insertBefore(target, sibling);
		} else if (inActive && (event.key === 'Delete' || event.key === 'Backspace') && target !== titleButton) {
			event.preventDefault();
			hiddenBox.append(target);
		} else if (!inActive && (event.key === 'Enter' || event.key === ' ')) {
			event.preventDefault();
			activeBox.append(target);
		} else return;
		save();
		buttons.get(target.dataset.key ?? '')?.focus();
	};
	for (const button of buttons.values()) {
		button.addEventListener('pointerdown', startDrag);
		button.addEventListener('keydown', keyMove);
	}

	// xfwm_settings_theme_selection_changed: themes that set button_layout or title_alignment
	// in their themerc make those controls insensitive.
	let generation = 0;
	const syncTheme = async (): Promise<void> => {
		const ticket = ++generation;
		themes.sync();
		const fixed = await xfwmThemeOverrides(xfconf.getProperty('xfwm4', '/general/theme'));
		if (ticket !== generation) return;
		activeFieldset.disabled = fixed.buttonLayout;
		hiddenFieldset.disabled = fixed.buttonLayout;
		layoutFrame.root.classList.toggle('vo-insensitive', fixed.buttonLayout);
		alignSelect.disabled = fixed.titleAlignment;
		alignFrame.root.classList.toggle('vo-insensitive', fixed.titleAlignment);
		await paintIcons();
	};
	const syncAll = (): void => {
		titleFont.sync();
		alignSelect.value = xfconf.getProperty('xfwm4', '/general/title_alignment');
		renderLayout();
		void syncTheme();
	};
	addCleanup(
		xfconf.subscribe((change) => {
			if (change.channel === 'xfwm4') syncAll();
		})
	);
	syncAll();
	return root;
};

export const createSettingsMnemonics = createMnemonics;
export type SettingsMnemonics = Mnemonics;
