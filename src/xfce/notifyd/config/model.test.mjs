import test from 'node:test';
import assert from 'node:assert/strict';
import { readConfig, writeConfig, sensitivity, listThemes, themeChanged, setAppSwitch, forgetApplication, knownApplications, updateAppSwitches,
	normalizeConfig, strMatchString, desktopValue, previewArgs, PreviewSender } from './model.ts';
import { knownApplicationsProp, mutedApplicationsProp, deniedCriticalNotificationsProp, excludedFromLogApplicationsProp } from '../xfce-notify-common.ts';

function channel(initial = {}) {
	const values = new Map(Object.entries(initial)), calls = [];
	return { values, calls, getProperty: async (path, fallback) => values.get(path) ?? fallback, hasProperty: async path => values.has(path),
		setProperty: async (path, value, signature) => { values.set(path, value); calls.push(['set', path, value, signature]); },
		resetProperty: async (path, recursive) => { values.delete(path); calls.push(['reset', path, recursive]); } };
}

test('config binds exact xfconf types and derives sensitivity from live settings', async () => {
	const c = channel({ '/date-time-format': 'custom', '/notification-log': true, '/do-not-disturb': true });
	const values = await readConfig(c);
	assert.equal(values['/date-time-custom-format'], '%a %H:%M:%S');
	assert.deepEqual(sensitivity(values), { showDndInfo: true, minWidth: false, expireTimeout: true, customDateTime: true, logLevel: true, logMaxSize: true });
	await writeConfig(c, '/initial-opacity', 0.71);
	await writeConfig(c, '/min-width', 200);
	await writeConfig(c, '/expire-timeout', 11);
	await writeConfig(c, '/do-not-disturb', false);
	assert.deepEqual(c.calls.map(a => a.at(-1)), ['d', 'u', 'i', 'b']);
	await assert.rejects(writeConfig(c, '/min-width', -1), /Invalid value/);
	await assert.rejects(writeConfig(c, '/notify-location', 'unknown'), /Invalid value/);
	await assert.rejects(writeConfig(c, '/unrelated', true), /Unknown/);
});

test('theme selector keeps the readdir-order append/prepend rule, dedupes and never adds the current theme', async () => {
	const dirs = new Map([['/home/u/.themes', ['Private', 'Default']], ['/usr/share/themes', ['Default', 'Smoke', 'not-notifyd', 'Bright', 'ZOMG-PONIES!', 'dir']]]);
	const fs = {
		readDir: async path => { if (!dirs.has(path)) throw Error('missing'); return dirs.get(path); },
		stat: async path => { if (path.includes('not-notifyd')) throw Error('missing'); return { directory: path.includes('/dir/') }; },
	};
	// ~/.themes: Private appended, Default ("Default/..." < "Private/...") prepended.
	// /usr/share/themes: Default skipped, Smoke appended (first), not-notifyd
	// only moves the previous path, Bright < not-notifyd prepended,
	// ZOMG-PONIES! > Bright appended, dir is not a regular gtk.css.
	assert.deepEqual(await listThemes(fs, { HOME: '/home/u' }), ['Bright', 'Default', 'Private', 'Smoke', 'ZOMG-PONIES!']);
	assert.deepEqual(themeChanged(['Default', 'Smoke'], 'Smoke'), { themes: ['Default', 'Smoke'], preview: true });
	assert.deepEqual(themeChanged(['Default', 'Smoke'], 'Missing'), { themes: ['Default', 'Smoke', 'Missing'], preview: false });
	assert.deepEqual(themeChanged(['Smoke'], undefined), { themes: ['Smoke', 'Default'], preview: false });
});

test('setup writes back combo defaults, the custom date default and clamped spin values', async () => {
	const c = channel({ '/notification-display-fields': 'bogus', '/show-notifications-on': 1, '/date-time-format': 'iso8601',
		'/min-width': 5000, '/initial-opacity': 1.005, '/expire-timeout': 0, '/log-max-size': 50, '/notify-location': 'nowhere' });
	await normalizeConfig(c);
	assert.deepEqual(c.calls, [
		['set', '/notification-display-fields', 'full', 's'], ['set', '/show-notifications-on', 'active-monitor', 's'],
		['set', '/min-width', 1000, 'u'], ['set', '/initial-opacity', 1, 'd'], ['set', '/expire-timeout', 1, 'i'],
		['set', '/date-time-custom-format', '%a %H:%M:%S', 's'],
	]);
	const values = await readConfig(c);
	assert.equal(values['/notify-location'], 'nowhere', 'unknown position id leaves the combo empty');
	const d = channel({ '/date-time-custom-format': '%H' });
	await normalizeConfig(d);
	assert.deepEqual(d.calls, []);
});

test('known application toggles preserve reversed senses and upstream forget ordering', async () => {
	const c = channel({
		[knownApplicationsProp]: ['foo', 'bar', ''],
		[mutedApplicationsProp]: ['foo'],
		[deniedCriticalNotificationsProp]: ['foo'],
		[excludedFromLogApplicationsProp]: ['foo'],
	});
	const apps = await knownApplications(c, new Map([['bar', 7], ['foo', 1]]), [{ id: 'bar.desktop', name: 'Bar App', icon: 'bar' }]);
	assert.deepEqual(apps.map(a => [a.id, a.name, a.count, a.sensitive]), [['bar', 'Bar App', 7, true], ['foo', 'foo', 1, true], ['', 'Unspecified applications', 0, false]]);
	assert.equal(apps[1].allowCritical, false);
	assert.equal(apps[1].includeInLog, false);
	await setAppSwitch(c, 'bar', 'allowCritical', false);
	assert.deepEqual(c.values.get(deniedCriticalNotificationsProp), ['foo', 'bar']);
	await setAppSwitch(c, 'bar', 'allowCritical', true);
	await forgetApplication(c, 'foo');
	assert.equal(c.values.has(mutedApplicationsProp), false);
	assert.equal(c.values.has(deniedCriticalNotificationsProp), false);
	assert.deepEqual(c.values.get(knownApplicationsProp), ['bar', '']);
	assert.deepEqual(c.values.get(excludedFromLogApplicationsProp), ['foo']);
	assert.equal(c.calls.at(-1)[1], knownApplicationsProp);
	await assert.rejects(forgetApplication(c, ''), /unspecified/);
});

test('known application rows: fuzzy initial mute, raw-name sort, unspecified defaults, exact switch updates', async () => {
	const c = channel({
		[knownApplicationsProp]: ['Zeta', 'alpha', '', 'Firefox Nightly', 'firefox'],
		[mutedApplicationsProp]: ['Firefox', ''],
		[deniedCriticalNotificationsProp]: [''],
		[excludedFromLogApplicationsProp]: [''],
	});
	const entries = [{ id: 'org.mozilla.firefox.desktop', name: 'Firefox Web Browser', icon: 'firefox' }];
	const apps = await knownApplications(c, new Map(), entries);
	// g_utf8_collate under musl is code point order: "" < "Firefox Nightly" < "Firefox Web Browser" < "Zeta" < "alpha".
	assert.deepEqual(apps.map(a => a.id), ['', 'Firefox Nightly', 'firefox', 'Zeta', 'alpha']);
	assert.deepEqual(apps.map(a => a.name), ['Unspecified applications', 'Firefox Nightly', 'Firefox Web Browser', 'Zeta', 'alpha']);
	assert.deepEqual(apps.map(a => a.muted), [false, true, true, true, true], 'muted "" has no tokens and matches every known app');
	assert.deepEqual([apps[0].allowCritical, apps[0].includeInLog, apps[0].icon], [true, true, null]);
	assert.equal(apps[2].icon, 'firefox');
	const updated = updateAppSwitches(apps, mutedApplicationsProp, ['firefox']);
	assert.deepEqual(updated.map(a => a.muted), [false, false, true, false, false]);
	assert.deepEqual(updateAppSwitches(apps, excludedFromLogApplicationsProp, undefined).map(a => a.includeInLog), [true, true, true, true, true]);
	assert.equal(strMatchString('fire', 'org.mozilla.Firefox'), true);
	assert.equal(strMatchString('mozilla fox', 'org.mozilla.Firefox'), false);
	assert.equal(desktopValue('demo', 'name', [{ id: 'demo.desktop', name: 'Demo' }]), 'Demo');
	assert.equal(desktopValue('', 'name', entries), null);
});

test('preview sends the libnotify 0.8.9 Notify call for the server spec version', async () => {
	assert.deepEqual(previewArgs('1.2', 77), ['Xfce4-notifyd settings', 0, '', 'Notification Preview', 'This is what notifications will look like',
		['button', 'Button'], [['image-path', { signature: 's', value: 'org.xfce.notification' }], ['sender-pid', { signature: 'x', value: 77n }]], -1]);
	assert.deepEqual(previewArgs('1.1')[6], [['image_path', { signature: 's', value: 'org.xfce.notification' }]]);
	assert.equal(previewArgs('1.0')[2], 'org.xfce.notification');
	const calls = [];
	const bus = { call: async (...args) => { calls.push(args[3]); return args[3] === 'GetServerInformation' ? ['Xfce Notify Daemon', 'Xfce', '0.9.7', '1.2'] : [42]; } };
	const sender = new PreviewSender(bus, 9);
	assert.equal(await sender.send(), 42);
	await sender.send();
	sender.ownerChanged();
	await sender.send();
	assert.deepEqual(calls, ['GetServerInformation', 'Notify', 'Notify', 'GetServerInformation', 'Notify']);
	const failing = new PreviewSender({ call: async () => { throw Error('ServiceUnknown'); } });
	await assert.rejects(failing.send(), /ServiceUnknown/);
});
