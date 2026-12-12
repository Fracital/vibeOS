// An application finder for the HTML desktop, after xfce4-appfinder's
// expanded window (src/appfinder-window.c): a search entry, the menu's
// categories on the left (from the same applications folder and XFCE menu as
// the Applications Menu) and the matching applications on the right. Enter
// or a double click launches the selected application.
import type { DesktopAPI } from './types';
import { iconUrl } from './types';
import type { DesktopEntry } from './desktopEntry';
import { applicationsMenu, launchEntry, onApplicationsChanged, setIconImage, visibleApplications } from './appRegistry';
import type { MenuNodeMenu } from './xdgMenu';
import './appFinder.css';

const create = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text) node.textContent = text;
	return node;
};

// the entries of a menu and its submenus
const menuEntries = (menu: MenuNodeMenu): DesktopEntry[] =>
	menu.items.flatMap((item) => (item.kind === 'item' ? [item.entry] : item.kind === 'menu' ? menuEntries(item) : []));

// appfinder-model.c matches the name, generic name, comment, command and
// keywords, case insensitively
const matches = (entry: DesktopEntry, words: string[]): boolean => {
	const haystack = [entry.name, entry.genericName, entry.comment, entry.exec, ...entry.keywords].join('\n').toLowerCase();
	return words.every((word) => haystack.includes(word));
};

export const openAppFinder = (api: DesktopAPI): void => {
	api.openWindow({
		title: 'App Finder',
		appId: 'app-finder',
		icon: iconUrl('actions/16/system-search.png'),
		width: 560,
		height: 420,
		minWidth: 360,
		minHeight: 240,
		render: (win) => {
			const root = create('div', 'vo-app-root vo-appfinder');
			const search = create('input', 'vo-appfinder-search');
			search.type = 'search';
			search.placeholder = 'Enter search phrase here';
			search.setAttribute('aria-label', 'Search applications');
			const body = create('div', 'vo-appfinder-body');
			const categories = create('div', 'vo-appfinder-categories');
			categories.setAttribute('role', 'listbox');
			categories.setAttribute('aria-label', 'Categories');
			const list = create('div', 'vo-appfinder-list');
			list.setAttribute('role', 'listbox');
			list.setAttribute('aria-label', 'Applications');
			const footer = create('div', 'vo-appfinder-footer');
			const launch = create('button', 'vo-app-button', 'Launch');
			launch.type = 'button';
			const close = create('button', 'vo-app-button', 'Close');
			close.type = 'button';
			close.addEventListener('click', () => win.close());
			footer.append(close, launch);
			body.append(categories, list);
			root.append(search, body, footer);
			win.content.replaceChildren(root);
			let category = '';
			let selected: DesktopEntry | null = null;
			let shown: DesktopEntry[] = [];
			const run = (entry: DesktopEntry | null): void => {
				if (!entry) return;
				void launchEntry(entry);
				win.close();
			};
			const select = (entry: DesktopEntry | null): void => {
				selected = entry;
				for (const row of list.querySelectorAll<HTMLElement>('.vo-appfinder-row'))
					row.setAttribute('aria-selected', String(row.dataset.desktopId === entry?.id));
				launch.disabled = !entry;
			};
			const draw = (): void => {
				const menu = applicationsMenu();
				const groups = menu.items.filter((item): item is MenuNodeMenu => item.kind === 'menu');
				categories.replaceChildren();
				for (const [name, label, icon] of [['', 'All Applications', 'categories/16/applications-other.png'], ...groups.map((group) => [group.name, group.label, group.icon])]) {
					const row = create('button', 'vo-appfinder-category');
					row.type = 'button';
					row.setAttribute('role', 'option');
					row.setAttribute('aria-selected', String(name === category));
					const image = create('img');
					image.alt = '';
					setIconImage(image, icon);
					row.append(image, create('span', '', label));
					row.addEventListener('click', () => {
						category = name;
						draw();
					});
					categories.append(row);
				}
				const group = groups.find((item) => item.name === category);
				const pool = group ? menuEntries(group) : visibleApplications();
				const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
				shown = pool.filter((entry, index) => pool.findIndex((other) => other.id === entry.id) === index && matches(entry, words));
				list.replaceChildren();
				for (const entry of shown) {
					const row = create('div', 'vo-appfinder-row');
					row.setAttribute('role', 'option');
					row.dataset.desktopId = entry.id;
					row.title = entry.comment;
					const image = create('img');
					image.alt = '';
					setIconImage(image, entry.icon);
					const text = create('span', 'vo-appfinder-text');
					text.append(create('strong', '', entry.name), create('small', '', entry.comment || entry.genericName));
					row.append(image, text);
					row.addEventListener('click', () => select(entry));
					row.addEventListener('dblclick', () => run(entry));
					list.append(row);
				}
				select(shown.find((entry) => entry.id === selected?.id) ?? shown[0] ?? null);
			};
			search.addEventListener('input', draw);
			const handleKey = (event: KeyboardEvent): void => {
				if (event.key === 'Escape') {
					event.preventDefault();
					event.stopPropagation();
					win.close();
					return;
				}
				if (event.key === 'Enter' && (event.target === search || list.contains(event.target as Node))) {
					event.preventDefault();
					run(selected);
				} else if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
					if (event.target === search && (event.key === 'Home' || event.key === 'End') && search.value.length > 0) return;
					event.preventDefault();
					const index = shown.findIndex((entry) => entry.id === selected?.id);
					let nextIndex = index;
					if (event.key === 'Home') nextIndex = 0;
					else if (event.key === 'End') nextIndex = shown.length - 1;
					else nextIndex = Math.max(0, Math.min(shown.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
					select(shown[nextIndex] ?? null);
					list.querySelector<HTMLElement>(`[aria-selected="true"]`)?.scrollIntoView({ block: 'nearest' });
				}
			};
			root.addEventListener('keydown', handleKey);
			launch.addEventListener('click', () => run(selected));
			draw();
			const stop = onApplicationsChanged(draw);
			queueMicrotask(() => search.focus({ preventScroll: true }));
			return stop;
		},
	});
};
