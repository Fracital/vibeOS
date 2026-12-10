import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ApplicationsMenuPlugin, VIBEDOS_SUITE_MENU_NAME, WINE_MENU_ICON, isolateWineMenu } from './applicationsmenu.ts';

const entry = (id, name, categories = []) => ({
	id,
	path: '/home/user/.local/share/vibeos/applications/' + id,
	name,
	categories,
	keywords: [],
});

test('isolateWineMenu moves Wine apps into vibeDOS Suite organized into 4 subcategories', async () => {
	const tree = {
		id: '/Xfce',
		name: 'Xfce',
		children: [
			{ kind: 'item', entry: entry('xfce4-run.desktop', 'Run Program...', ['X-Xfce-Toplevel']) },
			{ kind: 'separator' },
			{
				kind: 'menu',
				id: '/Xfce/Settings',
				name: 'Settings',
				icon: 'preferences-desktop',
				children: [{ kind: 'item', entry: entry('xfce-settings-manager.desktop', 'Settings Manager', ['Settings']) }],
			},
			{ kind: 'separator' },
			{
				kind: 'menu',
				id: '/Xfce/Accessories',
				name: 'Accessories',
				icon: 'applications-accessories',
				children: [
					{ kind: 'item', entry: entry('org.xfce.mousepad.desktop', 'Mousepad', ['Utility', 'TextEditor']) },
					{ kind: 'item', entry: entry('vibeos-win2k-notepad.desktop', 'Notepad', ['Wine', 'Utility']) },
				],
			},
			{
				kind: 'menu',
				id: '/Xfce/Games',
				name: 'Games',
				icon: 'applications-games',
				children: [
					{ kind: 'item', entry: entry('vibeos-game-2048.desktop', '2048', ['Game']) },
					{ kind: 'item', entry: entry('vibeos-win2k-winmine.desktop', 'Minesweeper', ['Wine', 'Game']) },
					{ kind: 'item', entry: entry('vibeos-game-doom-win32.desktop', 'DOOM', ['Wine', 'Game']) },
				],
			},
			{
				kind: 'menu',
				id: '/Xfce/Multimedia',
				name: 'Multimedia',
				icon: 'applications-multimedia',
				children: [
					{ kind: 'item', entry: entry('vibeos-winxp-sndvol32.desktop', 'Volume Control', ['Wine', 'AudioVideo']) },
					{ kind: 'item', entry: entry('vibeos-winxp-mplay32.desktop', 'Media Player', ['Wine', 'AudioVideo']) },
				],
			},
			{
				kind: 'menu',
				id: '/Xfce/System',
				name: 'System',
				icon: 'applications-system',
				children: [
					{ kind: 'item', entry: entry('xfce4-taskmanager.desktop', 'Task Manager', ['System']) },
					{ kind: 'item', entry: entry('vibeos-win2k-taskmgr.desktop', 'Task Manager', ['Wine', 'System']) },
					{ kind: 'item', entry: entry('vibeos-win2k-regedit.desktop', 'Registry Editor', ['Wine', 'System']) },
				],
			},
			{
				kind: 'menu',
				id: '/Xfce/Other',
				name: 'Other',
				icon: 'applications-other',
				children: [
					{ kind: 'item', entry: entry('vibeos-winxp-pinball.desktop', '3D Pinball', ['Wine', 'Game']) },
					{ kind: 'item', entry: entry('vibeos-winxp-mspaint.desktop', 'Paint', ['Wine']) },
				],
			},
			{ kind: 'separator' },
			{ kind: 'item', entry: entry('xfce4-about.desktop', 'About Xfce', ['X-Xfce-Toplevel']) },
		],
	};

	const services = {
		env: { PATH: '/usr/bin' },
		icons: { lookup: async (name, size) => ({ url: name + '@' + size }) },
		fs: {
			stat: async () => { throw Error('ENOENT'); },
			openUrl: async path => ({ url: 'blob:' + path, releaseId: path }),
			releaseUrl: () => {},
		},
		garcon: { load: async () => tree },
		launcher: { launch: async () => {}, spawn: async () => 1 },
	};

	const plugin = new ApplicationsMenuPlugin(services, {}, 1, 16, 1);
	const state = await plugin.construct();
	const submenus = state.nodes.filter(n => n.kind === 'menu');
	assert.deepEqual(
		submenus.map(m => m.name),
		['Settings', 'Accessories', 'Games', 'System', VIBEDOS_SUITE_MENU_NAME],
		'empty Multimedia and Other are dropped and vibeDOS Suite is placed after System'
	);

	const byName = Object.fromEntries(submenus.map(m => [m.name, m]));
	assert.deepEqual(byName.Accessories.children.map(c => c.id), ['org.xfce.mousepad.desktop']);
	assert.deepEqual(byName.Games.children.map(c => c.id), ['vibeos-game-2048.desktop']);
	assert.deepEqual(byName.System.children.map(c => c.id), ['xfce4-taskmanager.desktop']);

	const suite = byName[VIBEDOS_SUITE_MENU_NAME];
	assert.equal(suite.icon, WINE_MENU_ICON + '@32');
	assert.deepEqual(
		suite.children.map(c => ({ name: c.name, icon: c.icon, ids: c.children.map(item => item.id) })),
		[
			{
				name: 'Accessories',
				icon: 'applications-accessories@32',
				ids: ['vibeos-win2k-notepad.desktop', 'vibeos-winxp-mspaint.desktop'],
			},
			{
				name: 'Games',
				icon: 'applications-games@32',
				ids: ['vibeos-winxp-pinball.desktop', 'vibeos-game-doom-win32.desktop', 'vibeos-win2k-winmine.desktop'],
			},
			{
				name: 'Multimedia',
				icon: 'applications-multimedia@32',
				ids: ['vibeos-winxp-mplay32.desktop', 'vibeos-winxp-sndvol32.desktop'],
			},
			{
				name: 'System Tools',
				icon: 'applications-system@32',
				ids: ['vibeos-win2k-regedit.desktop', 'vibeos-win2k-taskmgr.desktop'],
			},
		]
	);

	// vibeDOS Suite sits before the trailing separator and About Xfce
	const suiteIndex = state.nodes.findIndex(n => n.kind === 'menu' && n.name === VIBEDOS_SUITE_MENU_NAME);
	const aboutIndex = state.nodes.findIndex(n => n.kind === 'item' && n.id === 'xfce4-about.desktop');
	assert.ok(suiteIndex > 0 && suiteIndex < aboutIndex);
});

test('isolateWineMenu omits empty subcategories and re-groups existing vibeDOS Suite menu', () => {
	const nodes = [
		{
			kind: 'menu',
			id: '/Xfce/vibeDOS Suite',
			name: VIBEDOS_SUITE_MENU_NAME,
			icon: WINE_MENU_ICON,
			directory: null,
			children: [
				{ kind: 'item', entry: entry('vibeos-win2k-winmine.desktop', 'Minesweeper', ['Wine', 'Game']) },
				{ kind: 'item', entry: entry('vibeos-win2k-notepad.desktop', 'Notepad', ['Wine', 'Utility']) },
			],
		},
	];
	const result = isolateWineMenu(nodes);
	assert.equal(result.length, 1);
	assert.equal(result[0].kind, 'menu');
	assert.equal(result[0].name, VIBEDOS_SUITE_MENU_NAME);
	assert.deepEqual(
		result[0].children.map(c => c.name),
		['Accessories', 'Games']
	);
});

test('isolateWineMenu returns nodes unchanged when there are no Wine items', () => {
	const nodes = [
		{
			kind: 'menu',
			id: '/Xfce/Games',
			name: 'Games',
			icon: 'applications-games',
			children: [{ kind: 'item', entry: entry('vibeos-game-2048.desktop', '2048', ['Game']) }],
		},
	];
	assert.equal(isolateWineMenu(nodes), nodes);
});

test('xfceApplicationsMenu defines dedicated vibeDOS Suite submenu and excludes Wine from other categories', () => {
	const source = readFileSync(new URL('../../../../dom/xdgMenu.ts', import.meta.url), 'utf8');
	assert.match(source, /<Name>vibeDOS Suite<\/Name>[\s\S]*?<Directory>xfce-wine\.directory<\/Directory>[\s\S]*?<Category>Wine<\/Category>/);
	assert.match(source, /'xfce-wine\.directory': directory\('preferences-desktop-remote-desktop', 'vibeDOS Suite', 'Windows applications in vibeDOS Suite'\)/);
	for (const category of ['Accessories', 'Development', 'Education', 'Games', 'Graphics', 'Multimedia', 'Network', 'Office', 'Science', 'System']) {
		const block = source.match(new RegExp(`<Name>${category}</Name>[\\s\\S]*?</Menu>`));
		assert.ok(block, `missing ${category} menu`);
		assert.match(block[0], /<Exclude>[\s\S]*?<Category>Wine<\/Category>[\s\S]*?<\/Exclude>/, `${category} must exclude Wine`);
	}
});
