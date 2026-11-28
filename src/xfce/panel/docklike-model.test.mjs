import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KeyFile, asciiDtostr, parseValueAsInteger } from './plugins/docklike/keyfile.ts';
import { readPinned, writePinned, Settings } from './plugins/docklike/settings.ts';
import { rgbaParse, rgbaToString } from './plugins/docklike/rgba.ts';
import { getWord, pathBasename, pathDirname, trim, numericOnly } from './plugins/docklike/helpers.ts';
import { groupIndicator, IndicatorStyle, IndicatorOrientation } from './plugins/docklike/group.ts';
import { positionWidget, updatePosition, pointerDistance, arrowType, screenPositionFromSnap, ScreenPosition, menuOrientation, menuThreshold } from './plugins/docklike/group-menu.ts';
import { KeyStore, StoreList } from './plugins/docklike/store.ts';

export function memoryFs(files = {}) {
	const data = new Map(Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? new TextEncoder().encode(v) : v]));
	const dirs = new Set();
	const writes = [];
	return {
		data, dirs, writes,
		async readFile(path) { if (!data.has(path)) throw Error('ENOENT ' + path); return data.get(path); },
		async writeFileAtomic(path, bytes) { writes.push(path); data.set(path, bytes); },
		async mkdir(path) { dirs.add(path); },
		async stat(path) {
			if (data.has(path)) return { size: data.get(path).length, mtime: 0, directory: false, executable: true };
			const prefix = path.replace(/\/+$/, '') + '/';
			if (dirs.has(path.replace(/\/+$/, '')) || [...data.keys()].some(k => k.startsWith(prefix))) return { size: 0, mtime: 0, directory: true };
			throw Error('ENOENT ' + path);
		},
		text(path) { return new TextDecoder().decode(data.get(path)); },
	};
}

test('docklike key file follows GLib string list, escape and save rules', () => {
	const file = new KeyFile();
	file.loadFromData('# comment\n[user]\npinned = a;;b\\;c;\\sd;\nflag=true \nnum=12 \nbad=12x\n\n[other]\nk=v\n[user]\nnum=7\n');
	assert.deepEqual(file.getStringList('user', 'pinned'), ['a', '', 'b;c', ' d']);
	assert.equal(file.getBoolean('user', 'flag'), true);
	assert.equal(file.getInteger('user', 'num'), 7);
	assert.equal(file.getInteger('user', 'bad'), 0);
	assert.equal(file.getString('user', 'pinned'), null);
	file.setStringList('user', 'pinned', [' x', 'y;z']);
	file.setDouble('user', 'previewScale', 0.125);
	assert.equal(file.toData(), '[user]\npinned=\\sx;y\\;z;\nflag=true \nnum=12 \nbad=12x\nnum=7\npreviewScale=0.125\n\n[other]\nk=v\n');
	assert.equal(asciiDtostr(0.1), '0.10000000000000001');
	assert.equal(asciiDtostr(3), '3');
	assert.equal(parseValueAsInteger('  42 '), 42);
	assert.equal(parseValueAsInteger('3000000000'), null);
});

test('docklike pinned list keeps the 0.5.1 path compatibility and key file format', () => {
	assert.deepEqual(readPinned('[user]\npinned=/usr/share/applications/org.xfce.mousepad.desktop;firefox;\n'), ['org.xfce.mousepad', 'firefox']);
	assert.deepEqual(readPinned('[other]\npinned=a;\n'), []);
	assert.deepEqual(readPinned('[user]\npinned=a\\q;\n'), []);
	assert.equal(writePinned('[user]\n# c\nshowPreviews=false\n', ['a;b', 'c']), '[user]\nshowPreviews=false\npinned=a\\;b;c;\n');
	assert.equal(writePinned('', []), '[user]\npinned=\n');
});

test('docklike Settings::init defaults, clamping, compatibility save and feedback', async () => {
	const fs = memoryFs({ '/etc/xdg/xfce4/panel/docklike.rc': '[user]\npinned=/x/y/app.desktop;\niconSize=500\nindicatorColor=#ff0000\n' });
	const hooks = { calls: [], showPreviewsChanged() { this.calls.push('previews'); }, drawGroups() { this.calls.push('draw'); }, onPanelResize() { this.calls.push('resize'); }, themeLoad() { this.calls.push('theme'); } };
	const settings = new Settings({ fs, env: { HOME: '/home/u' }, pluginName: 'docklike', uniqueId: 7 }, hooks);
	await settings.init();
	assert.equal(settings.mPath, '/home/u/.config/xfce4/panel/docklike-7.rc');
	assert.deepEqual(settings.pinnedAppList.get(), ['app']);
	assert.equal(settings.iconSize.get(), 128);
	assert.equal(rgbaToString(settings.indicatorColor.get()), 'rgb(255,0,0)');
	assert.equal(rgbaToString(settings.inactiveColor.get()), 'rgb(51,209,122)');
	assert.equal(settings.middleButtonBehavior.get(), 0);
	await settings.flush();
	// the converted pinned id differs from the raw list, so the set saved
	assert.deepEqual(fs.writes, ['/home/u/.config/xfce4/panel/docklike-7.rc']);
	assert.match(fs.text(settings.mPath), /pinned=app;/);
	settings.iconSize.set(5);
	assert.equal(settings.iconSize.get(), 16);
	settings.showWindowCount.set(true);
	settings.indicatorColorFromTheme.set(true);
	assert.deepEqual(hooks.calls, ['resize', 'draw', 'theme', 'draw']);
	await settings.flush();
	assert.match(fs.text(settings.mPath), /iconSize=16\nindicatorColor=#ff0000\nshowWindowCount=true\nindicatorColorFromTheme=true/);
	const fresh = new Settings({ fs, env: { HOME: '/home/u' }, pluginName: 'docklike', uniqueId: 8 }, hooks);
	await fresh.init();
	assert.equal(fresh.iconSize.get(), 128, 'XDG_CONFIG_DIRS default applies to a plugin without its own rc');
});

test('docklike gdk_rgba_parse and gdk_rgba_to_string', () => {
	assert.deepEqual(rgbaParse('rgb(53,132,228)'), { red: 53 / 255, green: 132 / 255, blue: 228 / 255, alpha: 1 });
	assert.equal(rgbaToString(rgbaParse('rgba( 10 , 20 , 30 , 0.5 )')), 'rgba(10,20,30,0.5)');
	assert.equal(rgbaToString(rgbaParse('rgb(100%,0%,50%)')), 'rgb(255,0,128)');
	assert.equal(rgbaToString(rgbaParse('#abc')), 'rgb(170,187,204)');
	assert.equal(rgbaParse('rgb(1,2)'), null);
	assert.equal(rgbaParse('blue'), null);
});

test('docklike Help::String helpers keep their C++ edge cases', () => {
	assert.equal(getWord('  firefox --new  ', 0), 'firefox');
	assert.equal(getWord('a b c', 2), 'c');
	assert.equal(getWord('a b  ', -1), 'b');
	assert.equal(getWord('a', 3), '');
	assert.equal(pathBasename('/usr/bin/foo --arg /tmp/x'), 'x');
	assert.equal(pathBasename('org.xfce.mousepad.desktop', true), 'org.xfce.mousepad');
	assert.equal(pathBasename('/a/b/'), 'b');
	assert.equal(pathDirname('/usr/share/applications/x.desktop'), '/usr/share/applications');
	assert.equal(pathDirname('/x'), '/');
	assert.equal(trim(' "Firefox" '), 'Firefox');
	assert.equal(trim('   '), '');
	assert.equal(numericOnly('a1b2'), '12');
});

test('docklike stores: push front, pushSecond, list index of a missing value', () => {
	const store = new KeyStore();
	store.pushSecond('a', 1);
	store.push('b', 2);
	store.pushSecond('c', 3);
	assert.deepEqual(store.mList.map(p => p[0]), ['b', 'c', 'a']);
	assert.equal(store.pop('c'), 3);
	assert.equal(store.get('c'), null);
	const list = new StoreList();
	list.push('x');
	assert.equal(list.getIndex('y'), 1);
});

const blue = { red: 0, green: 0, blue: 1, alpha: 1 }, green = { red: 0, green: 1, blue: 0, alpha: 1 };
const indicator = (extra) => groupIndicator({ width: 48, height: 48, active: false, windowsCount: 1, indicatorStyle: 0, inactiveIndicatorStyle: 0,
	indicatorOrientation: 0, colorFromTheme: null, indicatorColor: blue, inactiveColor: green, mode: 0, screenPosition: ScreenPosition.S, ...extra });

test('docklike onDraw indicator geometry for each style', () => {
	// bars at the bottom of a bottom panel: round (48 * 0.935f) = 45
	assert.deepEqual(indicator({}), [{ kind: 'rect', x: 0, y: 45, width: 48, height: 3, fill: { type: 'solid', rgba: green } }]);
	const two = indicator({ windowsCount: 2, active: true });
	assert.equal(two.length, 2);
	assert.equal(two[0].fill.rgba, blue);
	assert.deepEqual([two[1].x, two[1].y, two[1].width, two[1].height, two[1].fill.type], [42, 45, 6, 3, 'linear']);
	// automatic orientation follows a left deskbar panel
	assert.deepEqual(indicator({ mode: 2, screenPosition: ScreenPosition.W })[0], { kind: 'rect', x: 0, y: 0, width: 3, height: 48, fill: { type: 'solid', rgba: green } });
	// a floating panel leaves the automatic orientation unset: nothing drawn
	assert.deepEqual(indicator({ screenPosition: ScreenPosition.FloatingH }), []);
	const rects = indicator({ inactiveIndicatorStyle: IndicatorStyle.Rects, windowsCount: 2 });
	assert.deepEqual(rects.map(r => [r.x, r.width]), [[24 - 2 - 10, 10], [26, 10]]);
	const single = indicator({ inactiveIndicatorStyle: IndicatorStyle.Rects });
	assert.deepEqual([single[0].x, single[0].width], [19, 10]);
	const dots = indicator({ inactiveIndicatorStyle: IndicatorStyle.Dots, indicatorOrientation: IndicatorOrientation.Top, windowsCount: 2 });
	assert.equal(dots.length, 2);
	assert.ok(Math.abs(dots[0].y - 0.48) < 1e-9);
	assert.equal(indicator({ inactiveIndicatorStyle: IndicatorStyle.Ciliora, windowsCount: 2 })[0].width, 42);
	assert.equal(indicator({ inactiveIndicatorStyle: IndicatorStyle.Circles })[0].radius, 48 * 0.0375);
	assert.deepEqual(indicator({ inactiveIndicatorStyle: IndicatorStyle.None }), []);
	assert.deepEqual(indicator({ windowsCount: 0 }), []);
	assert.equal(indicator({ colorFromTheme: blue })[0].fill.rgba, blue);
});

test('docklike group menu placement, pointer distance and orientation', () => {
	const monitor = { x: 0, y: 0, width: 1000, height: 800 };
	assert.equal(arrowType(ScreenPosition.S, { x: 0, y: 770 }, monitor), 'up');
	assert.equal(arrowType(ScreenPosition.FloatingH, { x: 0, y: 100 }, monitor), 'down');
	const button = { x: 100, y: 770, width: 40, height: 30 };
	const wx = positionWidget(button, { width: 200, height: 100 }, 'up', monitor);
	assert.deepEqual(wx, { x: 100, y: 670 });
	assert.deepEqual(updatePosition(wx.x, wx.y, { width: 200, height: 100 }, button, 0, monitor), { x: 20, y: 670 });
	// against the far edge, no centering
	const edge = positionWidget({ x: 950, y: 770, width: 40, height: 30 }, { width: 200, height: 100 }, 'up', monitor);
	assert.deepEqual(updatePosition(edge.x, edge.y, { width: 200, height: 100 }, button, 0, monitor), { x: 800, y: 670 });
	assert.equal(pointerDistance({ x: 10, y: 10, width: 100, height: 50 }, 0, 100), 40);
	assert.equal(screenPositionFromSnap(12, true), ScreenPosition.S);
	assert.equal(screenPositionFromSnap(5, false), ScreenPosition.W);
	assert.equal(menuOrientation(true, 0), 'horizontal');
	assert.equal(menuOrientation(true, 1), 'vertical');
	assert.equal(menuThreshold(true), 2);
});
