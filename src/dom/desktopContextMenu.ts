import type { AppEntry, DesktopWindow } from './types';
import { assetUrl } from './types';
import { xfconf } from './xfconf';
import { setIconImage } from './appRegistry';
import './desktopContextMenu.css';

export interface DesktopContextMenuOptions {
	root: HTMLElement;
	// starts a vibeOS application by its app id (vibeos-open)
	launch(appId: string): void;
	openApplications(): void;
	applications?: () => AppEntry[];
	listWindows(): DesktopWindow[];
	refresh(): void;
	createLauncher?: () => void;
	createUrlLink?: () => void;
	createFolder?: () => void;
	createFile?: () => void;
	paste?: () => void;
	canPaste?: () => boolean;
	panelTop(): number;
	panelBottom(): number;
}

export const createDesktopContextMenu = (options: DesktopContextMenuOptions) => {
	const rootMenu = document.createElement('nav');
	const windowMenu = document.createElement('nav');
	const submenus: HTMLElement[] = [];
	let menuSerial = 0;
	rootMenu.className = 'vo-desktop-popup vo-desktop-root-menu';
	windowMenu.className = 'vo-desktop-popup vo-desktop-window-menu';
	rootMenu.setAttribute('role', 'menu');
	rootMenu.setAttribute('aria-label', 'Desktop menu');
	windowMenu.setAttribute('role', 'menu');
	windowMenu.setAttribute('aria-label', 'Window list');
	rootMenu.hidden = true;
	windowMenu.hidden = true;
	options.root.append(rootMenu, windowMenu);

	const dismiss = (): void => {
		rootMenu.hidden = true;
		windowMenu.hidden = true;
		for (const submenu of submenus) submenu.remove();
		submenus.length = 0;
	};
	const row = (
		parent: HTMLElement,
		label: string,
		action: () => void,
		suffix = '',
		icon = '',
		keepOpen = false
	): HTMLButtonElement => {
		const button = document.createElement('button');
		button.type = 'button';
		button.className = 'vo-desktop-popup-item';
		button.setAttribute('role', 'menuitem');
		if (icon) {
			const picture = document.createElement('img');
			picture.className = 'vo-desktop-popup-icon';
			picture.src = assetUrl('/tango/' + icon);
			picture.alt = '';
			button.append(picture);
		}
		const caption = document.createElement('span');
		caption.className = 'vo-desktop-popup-caption';
		caption.textContent = label;
		button.append(caption);
		if (suffix) {
			const mark = document.createElement('span');
			mark.className = 'vo-desktop-popup-suffix';
			mark.textContent = suffix;
			button.append(mark);
		}
		button.addEventListener('click', (event) => {
			event.stopPropagation();
			if (!keepOpen) dismiss();
			action();
		});
		parent.append(button);
		return button;
	};
	const separator = (parent: HTMLElement): void => {
		const element = document.createElement('div');
		element.className = 'vo-desktop-popup-separator';
		element.setAttribute('role', 'separator');
		parent.append(element);
	};
	const position = (menu: HTMLElement, x: number, y: number): void => {
		menu.style.maxHeight = Math.max(60, window.innerHeight - options.panelTop() - options.panelBottom() - 8) + 'px';
		menu.hidden = false;
		const maxX = Math.max(0, window.innerWidth - menu.offsetWidth - 2);
		const maxY = Math.max(options.panelTop(), window.innerHeight - options.panelBottom() - menu.offsetHeight - 2);
		menu.style.left = Math.max(0, Math.min(x, maxX)) + 'px';
		menu.style.top = Math.max(options.panelTop(), Math.min(y, maxY)) + 'px';
	};
	const collapseFrom = (depth: number): void => {
		while (submenus.length > depth) submenus.pop()?.remove();
		const menus = [rootMenu, ...submenus];
		for (const menu of menus)
			for (const button of menu.querySelectorAll('[aria-haspopup="menu"]'))
				button.setAttribute('aria-expanded', 'false');
		for (const submenu of submenus) {
			const owner = submenu.dataset.owner;
			for (const button of menus.flatMap((menu) => [...menu.querySelectorAll<HTMLButtonElement>('button')]))
				if (button.dataset.menuId === owner) button.setAttribute('aria-expanded', 'true');
		}
	};
	const openSubmenu = (anchor: HTMLButtonElement, entries: AppEntry[], depth: number, focusFirst = false): void => {
		if (submenus[depth]?.dataset.owner === anchor.dataset.menuId) {
			collapseFrom(depth + 1);
			if (focusFirst)
				submenus[depth]
					.querySelector<HTMLButtonElement>('button:not(:disabled)')
					?.focus({ preventScroll: true });
			return;
		}
		collapseFrom(depth);
		const submenu = document.createElement('nav');
		submenu.className = 'vo-desktop-popup vo-desktop-app-submenu';
		submenu.setAttribute('role', 'menu');
		submenu.setAttribute(
			'aria-label',
			anchor.querySelector('.vo-desktop-popup-caption')?.textContent || 'Applications'
		);
		submenu.dataset.owner = anchor.dataset.menuId;
		options.root.append(submenu);
		submenus.push(submenu);
		for (const [index, entry] of entries.entries()) {
			if (entry.separator) {
				if (submenu.lastElementChild && !submenu.lastElementChild.classList.contains('vo-desktop-popup-separator'))
					separator(submenu);
				continue;
			}
			if (!entry.action && !entry.children?.length) continue;
			const useGenericName = xfconf.getProperty('xfce4-panel', '/plugins/plugin-1/show-generic-names');
			const genericName = entry.genericName;
			const button = row(
				submenu,
				useGenericName && genericName ? genericName : entry.label,
				() => {
					if (entry.children?.length) {
						openSubmenu(button, entry.children, depth + 1, true);
						return;
					}
					entry.action?.();
				},
				entry.children?.length ? '▸' : '',
				'',
				!!entry.children?.length
			);
			button.dataset.menuId = 'application-' + ++menuSerial + '-' + index;
			if (entry.icon) {
				const image = document.createElement('img');
				image.className = 'vo-desktop-popup-icon';
				image.alt = '';
				setIconImage(image, entry.iconName ?? entry.icon);
				button.prepend(image);
			}
			if (entry.desktopId) button.dataset.desktopId = entry.desktopId;
			if (entry.children?.length) {
				button.setAttribute('aria-haspopup', 'menu');
				button.setAttribute('aria-expanded', 'false');
				button.addEventListener('pointerenter', () => openSubmenu(button, entry.children!, depth + 1));
			} else button.addEventListener('pointerenter', () => collapseFrom(depth + 1));
		}
		if (submenu.lastElementChild?.classList.contains('vo-desktop-popup-separator')) submenu.lastElementChild.remove();
		const rect = anchor.getBoundingClientRect();
		const width = submenu.offsetWidth;
		const desiredX = rect.right + width > window.innerWidth ? rect.left - width : rect.right;
		position(submenu, desiredX, rect.top);
		anchor.setAttribute('aria-expanded', 'true');
		if (focusFirst)
			submenu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
	};
	const showApplications = (anchor: HTMLButtonElement, focusFirst = false): void => {
		if (!options.applications) {
			dismiss();
			options.openApplications();
			return;
		}
		openSubmenu(anchor, options.applications(), 0, focusFirst);
	};
	const showRoot = (x: number, y: number): void => {
		dismiss();
		rootMenu.replaceChildren();
		const applications = row(
			rootMenu,
			'Applications',
			() => showApplications(applications, true),
			'▸',
			'categories/16/applications-other.png',
			true
		);
		applications.dataset.menuId = 'root:applications';
		if (options.applications) {
			applications.setAttribute('aria-haspopup', 'menu');
			applications.setAttribute('aria-expanded', 'false');
			applications.addEventListener('pointerenter', () => showApplications(applications));
		}
		separator(rootMenu);
		if (options.createLauncher)
			row(
				rootMenu,
				'Create Launcher...',
				options.createLauncher,
				'',
				'mimetypes/16/application-x-executable.png'
			);
		if (options.createUrlLink)
			row(rootMenu, 'Create URL Link...', options.createUrlLink, '', 'apps/16/internet-web-browser.png');
		if (options.createFolder)
			row(rootMenu, 'Create Folder...', options.createFolder, '', 'actions/16/folder-new.png');
		if (options.createFile)
			row(rootMenu, 'Create Empty File...', options.createFile, '', 'actions/16/document-new.png');
		if (options.paste) {
			const paste = row(rootMenu, 'Paste', options.paste, '', 'actions/16/edit-paste.png');
			paste.disabled = !options.canPaste?.();
		}
		if (options.createLauncher || options.createUrlLink || options.createFolder || options.createFile)
			separator(rootMenu);
		row(rootMenu, 'Open Terminal', () => options.launch('terminal'), '', 'apps/16/xfce-terminal.png');
		row(rootMenu, 'Open File Manager', () => options.launch('file-manager'), '', 'places/16/folder-home.png');
		separator(rootMenu);
		row(
			rootMenu,
			'Desktop Settings',
			() => options.launch('settings-desktop'),
			'',
			'apps/16/preferences-desktop-wallpaper.png'
		);
		row(rootMenu, 'Appearance', () => options.launch('settings-appearance'), '', 'apps/16/preferences-desktop-theme.png');
		row(rootMenu, 'Panel Settings', () => options.launch('settings-panel'), '', 'categories/16/xfce-system-settings.png');
		row(rootMenu, 'Refresh', options.refresh, '', 'actions/16/view-refresh.png');
		for (const button of rootMenu.querySelectorAll<HTMLButtonElement>('button')) {
			if (button === applications) continue;
			button.addEventListener('pointerenter', () => collapseFrom(0));
		}
		position(rootMenu, x, y);
		rootMenu.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
	};
	const showWindows = (x: number, y: number): void => {
		dismiss();
		windowMenu.replaceChildren();
		const windows = options
			.listWindows()
			.filter((win) => win.element.isConnected)
			.sort((a, b) => Number(b.element.style.zIndex) - Number(a.element.style.zIndex));
		if (!windows.length) {
			const empty = row(windowMenu, 'No open windows', () => {});
			empty.disabled = true;
		}
		for (const win of windows) {
			const title = win.element.getAttribute('aria-label') || 'Window';
			const item = document.createElement('div');
			item.className = 'vo-desktop-window-row';
			windowMenu.append(item);
			const focus = row(item, title, () => win.focus(), win.element.hidden ? '(minimized)' : '');
			focus.classList.add('vo-desktop-window-focus');
			const image = win.element.querySelector<HTMLImageElement>('.vo-title-icon');
			if (image) {
				const copy = image.cloneNode(true) as HTMLImageElement;
				copy.className = 'vo-desktop-popup-icon';
				focus.prepend(copy);
			}
			const minimize = row(item, '−', () => win.minimize());
			minimize.classList.add('vo-desktop-window-action');
			minimize.setAttribute('aria-label', 'Minimize ' + title);
			minimize.title = 'Minimize ' + title;
			const close = row(item, '×', () => win.close());
			close.classList.add('vo-desktop-window-action');
			close.setAttribute('aria-label', 'Close ' + title);
			close.title = 'Close ' + title;
		}
		position(windowMenu, x, y);
		windowMenu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
	};
	const contains = (target: EventTarget | null): boolean =>
		target instanceof Node &&
		(rootMenu.contains(target) || windowMenu.contains(target) || submenus.some((menu) => menu.contains(target)));
	const keydown = (event: KeyboardEvent): void => {
		const menu =
			submenus.find((item) => item.contains(document.activeElement)) ??
			(rootMenu.hidden ? (windowMenu.hidden ? null : windowMenu) : rootMenu);
		if (!menu) return;
		if (event.key === 'Escape') {
			dismiss();
			options.root.focus({ preventScroll: true });
			event.preventDefault();
			event.stopPropagation();
			return;
		}
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			const items = [...menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
			const current = items.indexOf(document.activeElement as HTMLButtonElement);
			const next = (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
			items[next]?.focus();
			event.preventDefault();
			event.stopPropagation();
		}
		if (event.key === 'ArrowRight') {
			const target = document.activeElement;
			if (target instanceof HTMLButtonElement && target.getAttribute('aria-haspopup') === 'menu') {
				target.click();
				event.preventDefault();
				event.stopPropagation();
			}
		}
		if (event.key === 'ArrowLeft' && submenus.length) {
			const submenu = submenus.find((item) => item.contains(document.activeElement)) ?? submenus.at(-1)!;
			const index = submenus.indexOf(submenu);
			const owner = submenu.dataset.owner;
			const parent = index > 0 ? submenus[index - 1] : rootMenu;
			collapseFrom(index);
			[...parent.querySelectorAll<HTMLButtonElement>('button')]
				.find((item) => item.dataset.menuId === owner)
				?.focus({ preventScroll: true });
			event.preventDefault();
			event.stopPropagation();
		}
	};
	document.addEventListener('keydown', keydown, true);
	return { showRoot, showWindows, dismiss, contains };
};
