const assert = require('node:assert/strict');
const { test } = require('node:test');
const { AppearanceSettings } = require('../../../../.parity/settings-tests/xfce/settings/appearance/main.js');

function fixture() {
	const dirs = new Map([
		['/home/xfce/.themes', ['Arc', 'Broken']],
		['/usr/share/themes', ['Adwaita', 'Arc', 'NoWM']],
		['/home/xfce/.icons', ['Tango', 'Hidden']],
		['/usr/share/icons', ['Tango', 'Adwaita', 'hicolor', 'Broken']],
	]);
	const files = new Map([
		['/home/xfce/.themes/Arc/gtk-3.0/gtk.css', ''],
		['/home/xfce/.themes/Arc/gtk-2.0/gtkrc', ''],
		['/home/xfce/.themes/Arc/xfwm4/themerc', ''],
		['/home/xfce/.themes/Arc/xfce-notify-4.0/gtk.css', ''],
		['/home/xfce/.themes/Arc/index.theme', '[Desktop Entry]\nName=Arc User\nName[de]=Arc Benutzer\nComment=User Arc'],
		['/home/xfce/.themes/Broken/gtk-2.0/gtkrc', ''],
		['/usr/share/themes/Arc/gtk-3.0/gtk.css', ''],
		['/usr/share/themes/Arc/index.theme', '[Desktop Entry]\nName=System Arc'],
		['/usr/share/themes/Adwaita/gtk-3.0/gtk.css', ''],
		['/usr/share/themes/NoWM/gtk-3.0/gtk.css', ''],
		['/home/xfce/.icons/Tango/index.theme', '[Icon Theme]\nName=Tango User\nComment=Theme\nDirectories=16x16/apps'],
		['/home/xfce/.icons/Hidden/index.theme', '[Icon Theme]\nDirectories=apps\nHidden=true'],
		['/usr/share/icons/Tango/index.theme', '[Icon Theme]\nName=Tango System\nDirectories=apps'],
		['/usr/share/icons/Adwaita/index.theme', '[Icon Theme]\nDirectories=apps'],
		['/usr/share/icons/Adwaita/icon-theme.cache', ''],
		['/usr/share/icons/hicolor/index.theme', '[Icon Theme]\nDirectories=apps'],
		['/usr/share/icons/hicolor/icon-theme.cache', ''],
		['/usr/share/icons/Broken/index.theme', '[Icon Theme]\nName=Missing directories'],
	]);
	const values = new Map([
		['xsettings:/Net/ThemeName', 'Arc'], ['xsettings:/Net/IconThemeName', 'Tango'],
		['xsettings:/Xfce/SyncThemes', true], ['xsettings:/Gtk/FontName', 'DejaVu Sans 10'],
	]);
	const events = [], writes = [], lookups = [], launches = [], signals = new Map();
	let signalId = 0;
	const xfconf = {
		channel(name) {
			return {
				async getProperty(path, fallback) { return values.get(name + ':' + path) ?? fallback; },
				async setProperty(path, value, signature) {
					values.set(name + ':' + path, value);
					writes.push([name, path, value, signature]);
				},
				connect(event, callback) {
					assert.equal(event, 'property-changed');
					signals.set(++signalId, callback);
					return signalId;
				},
				disconnect(id) { signals.delete(id); },
			};
		},
	};
	const fs = {
		async readDir(path) { if (!dirs.has(path)) throw Error('ENOENT'); return dirs.get(path); },
		async readFile(path) { if (!files.has(path)) throw Error('ENOENT'); return new TextEncoder().encode(files.get(path)); },
		async stat(path) {
			if (path === '/usr/bin/xfwm4') return {directory:false,executable:true};
			if (files.has(path)) return {directory:false};
			if (dirs.has(path)) return {directory:true};
			throw Error('ENOENT');
		},
	};
	const services = {
		xfconf, fs, env: {HOME:'/home/xfce', LANG:'de_DE.UTF-8'},
		icons: {async lookup(name,size,scale,options) {
			lookups.push([name,size,scale,options.theme]);
			return name === 'go-down' ? undefined : {url:'blob:' + options.theme + '/' + name};
		}},
		launcher: {async spawn(argv) { launches.push(argv); return 1; }},
	};
	const appearance = new AppearanceSettings(services, (type,payload) => events.push([type,payload]), 2);
	return {appearance, events, writes, lookups, launches, values, signals, services};
}

test('GTK3 theme collection uses guest resource paths, localized index names, duplicate precedence and component flags', async () => {
	const f = fixture();
	await f.appearance.appearanceSettingsLoadUiThemes();
	const {rows,selected} = f.events.at(-1)[1];
	assert.equal(selected, 'Arc');
	assert.deepEqual(rows.map(row => row.name), ['Adwaita','Arc','NoWM']);
	const arc = rows[1];
	assert.equal(arc.displayName, 'Arc Benutzer');
	assert.equal(arc.description, 'Gtk3, Gtk2, Xfwm4, Xfce4-notifyd');
	assert.equal(arc.comment, 'User Arc');
	assert.equal(arc.warning, false);
	assert.equal(rows[0].warning, true);
	f.appearance.dispose();
});

test('icon theme index validity, cache warnings and four upstream preview coordinates', async () => {
	const f = fixture();
	await f.appearance.appearanceSettingsLoadIconThemes();
	const {rows,selected} = f.events.at(-1)[1];
	assert.equal(selected, 'Tango');
	assert.deepEqual(rows.map(row => row.name), ['Adwaita','hicolor','Tango']);
	assert.match(rows[0].comment,/incomplete/);
	assert.match(rows[1].comment,/base set/);
	assert.match(rows[2].comment,/no cache file/);
	assert.deepEqual(rows[2].preview, [
		{x:4,y:4,url:'blob:Tango/folder'}, {x:24,y:4,url:'blob:Tango/image-missing'},
		{x:4,y:24,url:'blob:Tango/audio-volume-high'}, {x:24,y:24,url:'blob:Tango/web-browser'},
	]);
	assert.ok(f.lookups.every(([,size,scale]) => size === 16 && scale === 2));
	f.appearance.dispose();
});

test('selection writes same xsettings/xfwm4 paths, Adwaita fallback, icon-only isolation and no-match no-op', async () => {
	const f = fixture();
	await f.appearance.init();
	await f.appearance.cbUiThemeSelectionChanged('Arc');
	assert.deepEqual(f.writes.splice(0), [
		['xsettings','/Net/ThemeName','Arc','s'], ['xfwm4','/general/theme','Arc','s'],
	]);
	await f.appearance.cbUiThemeSelectionChanged('Adwaita');
	assert.deepEqual(f.writes.splice(0), [
		['xsettings','/Net/ThemeName','Adwaita','s'], ['xfwm4','/general/theme','Default','s'],
	]);
	await f.appearance.cbUiThemeSelectionChanged('NoWM');
	assert.deepEqual(f.writes.splice(0), [['xsettings','/Net/ThemeName','NoWM','s']]);
	await f.appearance.cbIconThemeSelectionChanged('Tango');
	assert.deepEqual(f.writes.splice(0), [['xsettings','/Net/IconThemeName','Tango','s']]);
	await f.appearance.cbUiThemeSelectionChanged('Missing');
	assert.deepEqual(f.writes, []);
	await f.appearance.cbXfwm4SyncSwitchToggled(false);
	assert.deepEqual(f.writes, [['xfwm4','/general/theme','Default','s']]);
	await f.appearance.cbXfwm4SyncLabelLinkActivated();
	assert.deepEqual(f.launches, [['xfwm4-settings']]);
	f.appearance.dispose();
	assert.equal(f.signals.size,0);
});

test('bound property read/write and external changes retain the precise xsettings type', async () => {
	const f = fixture();
	await f.appearance.init();
	assert.ok(f.events.some(([type,payload]) => type === 'property' && payload.path === '/Gtk/FontName' && payload.value === 'DejaVu Sans 10'));
	await f.appearance.setBoundProperty('/Gtk/ButtonImages', true);
	await f.appearance.setBoundProperty('/Gtk/MonospaceFontName', 'DejaVu Sans Mono 12');
	assert.deepEqual(f.writes, [
		['xsettings','/Gtk/ButtonImages',true,'b'], ['xsettings','/Gtk/MonospaceFontName','DejaVu Sans Mono 12','s'],
	]);
	await assert.rejects(() => f.appearance.setBoundProperty('/Gtk/ButtonImages','true'), TypeError);
	await assert.rejects(() => f.appearance.setBoundProperty('/some-other-setting',true), /Unknown/);
	f.values.set('xsettings:/Gtk/MenuImages',true);
	await f.appearance.appearanceSettingsDialogChannelPropertyChanged('/Gtk/MenuImages');
	assert.deepEqual(f.events.at(-1), ['property',{path:'/Gtk/MenuImages',value:true}]);
	f.values.set('xsettings:/Net/IconThemeName','Adwaita');
	await f.appearance.appearanceSettingsDialogChannelPropertyChanged('/Net/IconThemeName');
	assert.equal(f.events.at(-1)[1].selected,'Adwaita');
	f.appearance.dispose();
});

test('matching-theme switch defaults off; toggling on applies selected matching theme; off resets Default', async () => {
	const f = fixture();
	f.values.delete('xsettings:/Xfce/SyncThemes');
	f.values.set('xfwm4:/general/theme','Existing');
	await f.appearance.init();
	assert.ok(f.events.some(([type,value])=>type==='sync-visible' && value===true));
	assert.ok(f.events.some(([type,value])=>type==='property' && value.path==='/Xfce/SyncThemes' && value.value===false));
	assert.deepEqual(f.writes,[],'initial false must not reset existing WM theme');
	await f.appearance.cbUiThemeSelectionChanged('Arc');
	assert.deepEqual(f.writes.splice(0),[['xsettings','/Net/ThemeName','Arc','s']]);
	assert.equal(f.values.get('xfwm4:/general/theme'),'Existing');
	await f.appearance.setBoundProperty('/Xfce/SyncThemes',true);
	assert.deepEqual(f.writes.splice(0),[
		['xsettings','/Xfce/SyncThemes',true,'b'],
		['xsettings','/Net/ThemeName','Arc','s'],
		['xfwm4','/general/theme','Arc','s'],
	]);
	await f.appearance.cbUiThemeSelectionChanged('Adwaita');
	assert.equal(f.values.get('xfwm4:/general/theme'),'Default');
	await f.appearance.cbUiThemeSelectionChanged('Arc');
	assert.equal(f.values.get('xfwm4:/general/theme'),'Arc');
	await f.appearance.cbUiThemeSelectionChanged('NoWM');
	assert.equal(f.values.get('xfwm4:/general/theme'),'Arc');
	await f.appearance.cbIconThemeSelectionChanged('Adwaita');
	assert.equal(f.values.get('xfwm4:/general/theme'),'Arc');
	await f.appearance.setBoundProperty('/Xfce/SyncThemes',false);
	assert.equal(f.values.get('xfwm4:/general/theme'),'Default');
	f.values.set('xfwm4:/general/theme','Manual');
	await f.appearance.cbUiThemeSelectionChanged('Arc');
	assert.equal(f.values.get('xfwm4:/general/theme'),'Manual');
	await f.appearance.cbXfwm4SyncLabelLinkActivated();
	assert.deepEqual(f.launches,[['xfwm4-settings']]);
	f.appearance.dispose();
});

test('remote matching-theme changes and repeated notifications do not duplicate WM writes', async () => {
	const f = fixture();
	f.values.set('xsettings:/Xfce/SyncThemes',false);
	await f.appearance.init();
	f.values.set('xsettings:/Xfce/SyncThemes',true);
	await f.appearance.appearanceSettingsDialogChannelPropertyChanged('/Xfce/SyncThemes');
	await f.appearance.appearanceSettingsDialogChannelPropertyChanged('/Xfce/SyncThemes');
	assert.deepEqual(f.writes.splice(0),[
		['xsettings','/Net/ThemeName','Arc','s'],['xfwm4','/general/theme','Arc','s']
	]);
	f.values.set('xsettings:/Xfce/SyncThemes',false);
	await f.appearance.appearanceSettingsDialogChannelPropertyChanged('/Xfce/SyncThemes');
	assert.deepEqual(f.writes,[['xfwm4','/general/theme','Default','s']]);
	f.appearance.dispose();
});

test('failed sync binding does not perform matching-theme side effects', async () => {
	const f = fixture();
	f.values.set('xsettings:/Xfce/SyncThemes',false);
	const channel = f.services.xfconf.channel;
	f.services.xfconf.channel = name => {
		const result = channel(name);
		if (name==='xsettings') {
			const set = result.setProperty;
			result.setProperty = async (path,...args) => {
				if (path==='/Xfce/SyncThemes') throw Error('locked');
				return set(path,...args);
			};
		}
		return result;
	};
	const appearance = new AppearanceSettings(f.services,(...args)=>f.events.push(args));
	await appearance.init();
	await assert.rejects(appearance.setBoundProperty('/Xfce/SyncThemes',true),/locked/);
	assert.deepEqual(f.writes,[]);
	appearance.dispose();
});
