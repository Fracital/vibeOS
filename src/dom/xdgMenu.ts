// The applications menu the XFCE way: the freedesktop.org Desktop Menu
// Specification 1.1 applied to garcon's own xfce-applications.menu, as
// garcon (GarconMenu) and garcon-gtk build the menu of xfce4-panel's
// Applications Menu plugin and of xfdesktop. The menu file and the .directory
// files below are upstream garcon 4.21.0 (data/xfce/xfce-applications.menu and
// data/xfce/*.directory.in, LGPL-2.0-or-later, the same files the native
// session ships in /etc/xdg/menus and /usr/share/desktop-directories).
import type { DesktopEntry } from './desktopEntry';
import { desktopEntryFromText } from './desktopEntry';

export const xfceApplicationsMenuPath = '/etc/xdg/menus/xfce-applications.menu';
export const xfceApplicationsMenu = `<!DOCTYPE Menu PUBLIC "-//freedesktop//DTD Menu 1.0//EN"
  "http://www.freedesktop.org/standards/menu-spec/1.0/menu.dtd">

<Menu>
    <Name>Xfce</Name>

    <DefaultAppDirs/>
    <DefaultDirectoryDirs/>

    <Include>
        <Category>X-Xfce-Toplevel</Category>
    </Include>

    <Layout>
        <Filename>xfce4-run.desktop</Filename>
        <Separator/>
        <Filename>xfce4-terminal-emulator.desktop</Filename>
        <Filename>xfce4-file-manager.desktop</Filename>
        <Filename>xfce4-mail-reader.desktop</Filename>
        <Filename>xfce4-web-browser.desktop</Filename>
        <Separator/>
        <Menuname>Settings</Menuname>
        <Separator/>
        <Merge type="all"/>
        <Separator/>
        <Filename>xfce4-about.desktop</Filename>
        <Filename>xfce4-session-logout.desktop</Filename>
    </Layout>

    <Menu>
        <Name>Settings</Name>
        <Directory>xfce-settings.directory</Directory>
        <Include>
            <Category>Settings</Category>
        </Include>

        <Layout>
            <Filename>xfce-settings-manager.desktop</Filename>
            <Separator/>
            <Merge type="all"/>
        </Layout>

        <Menu>
            <Name>Screensavers</Name>
            <Directory>xfce-screensavers.directory</Directory>
            <Include>
                <Category>Screensaver</Category>
            </Include>
        </Menu>
    </Menu>

    <Menu>
        <Name>Accessories</Name>
        <Directory>xfce-accessories.directory</Directory>
        <Include>
            <Or>
                <Category>Accessibility</Category>
                <Category>Core</Category>
                <Category>Legacy</Category>
                <Category>Utility</Category>
            </Or>
        </Include>
        <Exclude>
            <Or>
                <Category>Wine</Category>
                <Filename>xfce4-file-manager.desktop</Filename>
                <Filename>xfce4-terminal-emulator.desktop</Filename>
                <Filename>xfce4-about.desktop</Filename>
                <Filename>xfce4-run.desktop</Filename>
            </Or>
        </Exclude>
    </Menu>

    <Menu>
        <Name>Development</Name>
        <Directory>xfce-development.directory</Directory>
        <Include>
            <Category>Development</Category>
        </Include>
        <Exclude>
            <Category>Wine</Category>
        </Exclude>
    </Menu>

    <Menu>
        <Name>Education</Name>
        <Directory>xfce-education.directory</Directory>
        <Include>
            <Category>Education</Category>
        </Include>
        <Exclude>
            <Category>Wine</Category>
        </Exclude>
    </Menu>

    <Menu>
        <Name>Games</Name>
        <Directory>xfce-games.directory</Directory>
        <Include>
            <Category>Game</Category>
        </Include>
        <Exclude>
            <Category>Wine</Category>
        </Exclude>
    </Menu>

    <Menu>
        <Name>Graphics</Name>
        <Directory>xfce-graphics.directory</Directory>
        <Include>
            <Category>Graphics</Category>
        </Include>
        <Exclude>
            <Category>Wine</Category>
        </Exclude>
    </Menu>

    <Menu>
        <Name>Multimedia</Name>
        <Directory>xfce-multimedia.directory</Directory>
        <Include>
            <Category>Audio</Category>
            <Category>Video</Category>
            <Category>AudioVideo</Category>
        </Include>
        <Exclude>
            <Category>Wine</Category>
        </Exclude>
    </Menu>

    <Menu>
        <Name>Network</Name>
        <Directory>xfce-network.directory</Directory>
        <Include>
            <Category>Network</Category>
        </Include>
        <Exclude>
            <Or>
                <Category>Wine</Category>
                <Filename>xfce4-mail-reader.desktop</Filename>
                <Filename>xfce4-web-browser.desktop</Filename>
            </Or>
        </Exclude>
    </Menu>

    <Menu>
        <Name>Office</Name>
        <Directory>xfce-office.directory</Directory>
        <Include>
            <Category>Office</Category>
        </Include>
        <Exclude>
            <Category>Wine</Category>
        </Exclude>
    </Menu>

    <Menu>
        <Name>Science</Name>
        <Directory>xfce-science.directory</Directory>
        <Include>
            <Category>Science</Category>
        </Include>
        <Exclude>
            <Category>Wine</Category>
        </Exclude>
    </Menu>

    <Menu>
        <Name>System</Name>
        <Directory>xfce-system.directory</Directory>
        <Include>
            <Or>
                <Category>Emulator</Category>
                <Category>System</Category>
            </Or>
        </Include>
        <Exclude>
            <Or>
                <Category>Wine</Category>
                <Filename>xfce4-session-logout.desktop</Filename>
            </Or>
        </Exclude>
    </Menu>

    <Menu>
        <Name>vibeDOS Suite</Name>
        <Directory>xfce-wine.directory</Directory>
        <Include>
            <Category>Wine</Category>
        </Include>
    </Menu>

    <Menu>
        <Name>Windows Desktops</Name>
        <Directory>xfce-windows-desktops.directory</Directory>
        <Include>
            <Category>X-vibeOS-WindowsDesktops</Category>
        </Include>

        <Menu>
            <Name>HLE Sessions</Name>
            <Directory>xfce-windows-hle.directory</Directory>
            <Include>
                <Category>X-vibeOS-WindowsHle</Category>
            </Include>
        </Menu>
    </Menu>

    <Menu>
        <Name>Other</Name>
        <Directory>xfce-other.directory</Directory>
        <OnlyUnallocated/>
        <Include>
            <All/>
        </Include>
    </Menu>
    <DefaultMergeDirs/>

</Menu>
`;

// the .directory files the menu names (Version, Type, Icon, Name, Comment of
// each upstream file, without the translations)
const directory = (icon: string, name: string, comment: string): string =>
	`[Desktop Entry]\nVersion=1.0\nType=Directory\nIcon=${icon}\nName=${name}\nComment=${comment}\n`;
export const desktopDirectoriesPath = '/usr/share/desktop-directories';
export const xfceDirectoryFiles: Readonly<Record<string, string>> = {
	'xfce-accessories.directory': directory('applications-accessories', 'Accessories', 'Common desktop tools and applications'),
	'xfce-development.directory': directory('applications-development', 'Development', 'Software development tools'),
	'xfce-education.directory': directory('applications-science', 'Education', 'Educational software'),
	'xfce-games.directory': directory('applications-games', 'Games', 'Games, puzzles, and other fun software'),
	'xfce-graphics.directory': directory('applications-graphics', 'Graphics', 'Graphics creation and manipulation applications'),
	'xfce-hardware.directory': directory('preferences-desktop-peripherals', 'Hardware', 'Settings for several hardware devices'),
	'xfce-multimedia.directory': directory('applications-multimedia', 'Multimedia', 'Audio and video players and editors'),
	'xfce-network.directory': directory('applications-internet', 'Internet', 'Applications for Internet access'),
	'xfce-office.directory': directory('applications-office', 'Office', 'Office and productivity applications'),
	'xfce-other.directory': directory('applications-other', 'Other', "Applications that don't fit into other categories"),
	'xfce-personal.directory': directory('preferences-desktop', 'Personal', 'Personal settings'),
	'xfce-science.directory': directory('applications-science', 'Science', 'Scientific software'),
	'xfce-screensavers.directory': directory('preferences-desktop-screensaver', 'Screensavers', 'Screensaver applets'),
	'xfce-settings.directory': directory('preferences-desktop', 'Settings', 'Desktop and system settings applications'),
	'xfce-system.directory': directory('applications-system', 'System', 'System tools and utilities'),
	'xfce-wine.directory': directory('preferences-desktop-remote-desktop', 'vibeDOS Suite', 'Windows applications in vibeDOS Suite'),
	'xfce-windows-desktops.directory': directory('computer', 'Windows Desktops', 'Windows and ReactOS desktop environments'),
	'xfce-windows-hle.directory': directory('computer', 'HLE Sessions', 'Windows shells run on the Win32 HLE without a virtual machine'),
};

type MenuRule =
	| { kind: 'category'; value: string }
	| { kind: 'filename'; value: string }
	| { kind: 'all' }
	| { kind: 'and' | 'or' | 'not'; rules: MenuRule[] };
type LayoutItem =
	| { kind: 'filename'; id: string }
	| { kind: 'menuname'; name: string }
	| { kind: 'separator' }
	| { kind: 'merge'; mode: 'menus' | 'files' | 'all' };

export interface MenuDefinition {
	name: string;
	directory: string;
	// Include and Exclude elements in document order
	rules: Array<{ include: boolean; rule: MenuRule }>;
	onlyUnallocated: boolean;
	deleted: boolean;
	layout: LayoutItem[] | null;
	defaultLayout: LayoutItem[] | null;
	menus: MenuDefinition[];
}

const childElements = (node: Element): Element[] => [...node.children];
const text = (node: Element): string => (node.textContent ?? '').trim();

const parseRule = (node: Element): MenuRule | null => {
	switch (node.tagName) {
		case 'Category':
			return { kind: 'category', value: text(node) };
		case 'Filename':
			return { kind: 'filename', value: text(node) };
		case 'All':
			return { kind: 'all' };
		case 'And':
		case 'Or':
		case 'Not': {
			const rules = childElements(node).flatMap((child) => parseRule(child) ?? []);
			return { kind: node.tagName === 'And' ? 'and' : node.tagName === 'Or' ? 'or' : 'not', rules };
		}
		default:
			return null;
	}
};

const parseLayout = (node: Element): LayoutItem[] =>
	childElements(node).flatMap((child): LayoutItem[] => {
		if (child.tagName === 'Filename') return [{ kind: 'filename', id: text(child) }];
		if (child.tagName === 'Menuname') return [{ kind: 'menuname', name: text(child) }];
		if (child.tagName === 'Separator') return [{ kind: 'separator' }];
		if (child.tagName === 'Merge') {
			const mode = child.getAttribute('type');
			return mode === 'menus' || mode === 'files' || mode === 'all' ? [{ kind: 'merge', mode }] : [];
		}
		return [];
	});

const parseMenu = (node: Element): MenuDefinition => {
	const menu: MenuDefinition = {
		name: '',
		directory: '',
		rules: [],
		onlyUnallocated: false,
		deleted: false,
		layout: null,
		defaultLayout: null,
		menus: [],
	};
	for (const child of childElements(node)) {
		switch (child.tagName) {
			case 'Name':
				menu.name = text(child);
				break;
			// the last Directory wins
			case 'Directory':
				menu.directory = text(child);
				break;
			case 'Include':
			case 'Exclude':
				// the children of Include and Exclude are combined with Or
				menu.rules.push({
					include: child.tagName === 'Include',
					rule: { kind: 'or', rules: childElements(child).flatMap((rule) => parseRule(rule) ?? []) },
				});
				break;
			case 'OnlyUnallocated':
				menu.onlyUnallocated = true;
				break;
			case 'NotOnlyUnallocated':
				menu.onlyUnallocated = false;
				break;
			case 'Deleted':
				menu.deleted = true;
				break;
			case 'NotDeleted':
				menu.deleted = false;
				break;
			case 'Layout':
				menu.layout = parseLayout(child);
				break;
			case 'DefaultLayout':
				menu.defaultLayout = parseLayout(child);
				break;
			case 'Menu': {
				const submenu = parseMenu(child);
				// menus of the same name merge, the later one's rules after the earlier one's
				const known = menu.menus.find((item) => item.name === submenu.name);
				if (known) {
					known.rules.push(...submenu.rules);
					known.menus.push(...submenu.menus);
					if (submenu.directory) known.directory = submenu.directory;
					if (submenu.layout) known.layout = submenu.layout;
					known.onlyUnallocated = submenu.onlyUnallocated || known.onlyUnallocated;
					known.deleted = submenu.deleted;
				} else menu.menus.push(submenu);
				break;
			}
		}
	}
	return menu;
};

export const parseMenuFile = (xml: string): MenuDefinition => {
	const document = new DOMParser().parseFromString(xml.replace(/<!DOCTYPE[^>]*>/, ''), 'application/xml');
	const root = document.documentElement;
	if (root.tagName !== 'Menu' || document.querySelector('parsererror')) throw Error('Invalid menu file');
	return parseMenu(root);
};

const matches = (rule: MenuRule, entry: DesktopEntry): boolean => {
	switch (rule.kind) {
		case 'category':
			return entry.categories.includes(rule.value);
		case 'filename':
			return entry.id === rule.value;
		case 'all':
			return true;
		case 'and':
			return rule.rules.every((child) => matches(child, entry));
		case 'or':
			return rule.rules.some((child) => matches(child, entry));
		case 'not':
			return !rule.rules.some((child) => matches(child, entry));
	}
};

export interface MenuNodeItem {
	kind: 'item';
	entry: DesktopEntry;
}
export interface MenuNodeSeparator {
	kind: 'separator';
}
export interface MenuNodeMenu {
	kind: 'menu';
	name: string;
	// the Name of its .directory file (the menu's display name)
	label: string;
	icon: string;
	comment: string;
	items: MenuNode[];
}
export type MenuNode = MenuNodeItem | MenuNodeSeparator | MenuNodeMenu;

export interface MenuEnvironment {
	// the entries of the application directories, desktop file id to entry
	entries: ReadonlyMap<string, DesktopEntry>;
	// the .directory files by file name
	directories: ReadonlyMap<string, DesktopEntry>;
	// whether an entry is shown (NoDisplay, OnlyShowIn, TryExec, ...)
	visible(entry: DesktopEntry): boolean;
	locale: string;
}

const defaultLayout: LayoutItem[] = [
	{ kind: 'merge', mode: 'menus' },
	{ kind: 'merge', mode: 'files' },
];

// builds the menu tree: the entries each menu matches (OnlyUnallocated menus
// in a second pass, with what no other menu took), then each menu's Layout
export const buildMenu = (definition: MenuDefinition, environment: MenuEnvironment): MenuNodeMenu => {
	const pool = [...environment.entries.values()].filter((entry) => entry.type === 'Application' && !entry.hidden);
	const allocated = new Set<string>();
	const selected = new Map<MenuDefinition, DesktopEntry[]>();
	const select = (menu: MenuDefinition, unallocatedPass: boolean): void => {
		if (menu.onlyUnallocated === unallocatedPass) {
			const chosen = new Map<string, DesktopEntry>();
			for (const { include, rule } of menu.rules)
				for (const entry of pool) {
					if (!matches(rule, entry)) continue;
					if (include) {
						if (!unallocatedPass || !allocated.has(entry.id)) chosen.set(entry.id, entry);
					} else chosen.delete(entry.id);
				}
			const list = [...chosen.values()];
			selected.set(menu, list);
			if (!unallocatedPass) for (const entry of list) allocated.add(entry.id);
		}
		for (const submenu of menu.menus) select(submenu, unallocatedPass);
	};
	select(definition, false);
	select(definition, true);
	const collator = new Intl.Collator(environment.locale.replace('_', '-'), { sensitivity: 'base' });
	const build = (menu: MenuDefinition, inherited: LayoutItem[]): MenuNodeMenu => {
		const dir = environment.directories.get(menu.directory);
		const label = dir?.name || menu.name;
		const layout = menu.layout ?? inherited;
		const childLayout = menu.defaultLayout ?? inherited;
		const files = (selected.get(menu) ?? []).filter((entry) => environment.visible(entry));
		const menus = menu.menus
			.filter((submenu) => !submenu.deleted)
			.map((submenu) => build(submenu, childLayout))
			.filter((node) => node.items.some((item) => item.kind !== 'separator'));
		// a Merge leaves out what the Layout names explicitly, before or after it
		const placedFiles = new Set<string>(layout.flatMap((item) => (item.kind === 'filename' ? [item.id] : [])));
		const placedMenus = new Set<MenuNodeMenu>(
			menus.filter((node) => layout.some((item) => item.kind === 'menuname' && item.name === node.name))
		);
		const sortName = (node: MenuNode): string =>
			node.kind === 'item' ? node.entry.name : node.kind === 'menu' ? node.label : '';
		const byName = (a: MenuNode, b: MenuNode): number => collator.compare(sortName(a), sortName(b));
		const items: MenuNode[] = [];
		for (const item of layout) {
			if (item.kind === 'filename') {
				const entry = files.find((file) => file.id === item.id);
				if (entry && !items.some((node) => node.kind === 'item' && node.entry.id === entry.id))
					items.push({ kind: 'item', entry });
			} else if (item.kind === 'menuname') {
				const node = menus.find((submenu) => submenu.name === item.name);
				if (node && !items.includes(node)) items.push(node);
			} else if (item.kind === 'separator') items.push({ kind: 'separator' });
			else {
				const restMenus = item.mode === 'files' ? [] : menus.filter((node) => !placedMenus.has(node));
				const restFiles: MenuNode[] =
					item.mode === 'menus'
						? []
						: files.filter((file) => !placedFiles.has(file.id)).map((entry) => ({ kind: 'item', entry }));
				// Merge type="all" sorts menus and files together, the others each by name
				const merged = item.mode === 'all' ? [...restMenus, ...restFiles].sort(byName) : [...restMenus.sort(byName), ...restFiles.sort(byName)];
				for (const node of merged) {
					if (node.kind === 'menu') placedMenus.add(node);
					else if (node.kind === 'item') placedFiles.add(node.entry.id);
					items.push(node);
				}
			}
		}
		// garcon-gtk shows no separator first, last or next to another one
		const cleaned = items.filter(
			(node, index) => node.kind !== 'separator' || (index > 0 && items[index - 1].kind !== 'separator')
		);
		while (cleaned[0]?.kind === 'separator') cleaned.shift();
		while (cleaned.at(-1)?.kind === 'separator') cleaned.pop();
		return { kind: 'menu', name: menu.name, label, icon: dir?.icon ?? '', comment: dir?.comment ?? '', items: cleaned };
	};
	return build(definition, defaultLayout);
};

export const parseDirectoryFiles = (files: Readonly<Record<string, string>>, locale: string): Map<string, DesktopEntry> => {
	const result = new Map<string, DesktopEntry>();
	for (const [name, content] of Object.entries(files)) {
		const entry = desktopEntryFromText(name, desktopDirectoriesPath + '/' + name, content, locale);
		if (entry && entry.type === 'Directory') result.set(name, entry);
	}
	return result;
};
