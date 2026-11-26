import test from 'node:test';
import assert from 'node:assert/strict';
import { readConfig, writeConfig, sensitivity, listThemes, setAppSwitch, forgetApplication, knownApplications, previewNotification } from './model.ts';
import { knownApplicationsProp, mutedApplicationsProp, deniedCriticalNotificationsProp, excludedFromLogApplicationsProp } from '../xfce-notify-common.ts';

function channel(initial = {}) {
	const values = new Map(Object.entries(initial)), calls = [];
	return { values, calls, getProperty: async (path, fallback) => values.get(path) ?? fallback,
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

test('theme selector searches guest home and XDG dirs, deduplicates and keeps current', async () => {
	const dirs = new Map([['/home/u/.themes', ['Private', 'Default']], ['/usr/share/themes', ['Default', 'Smoke', 'ZOMG-PONIES!', 'not-notifyd']]]);
	const fs = {
		readDir: async path => { if (!dirs.has(path)) throw Error('missing'); return dirs.get(path); },
		stat: async path => { if (path.includes('not-notifyd')) throw Error('missing'); return { directory: false }; },
	};
	assert.deepEqual(await listThemes(fs, { HOME: '/home/u' }, 'Missing'), ['Default', 'Private', 'Smoke', 'ZOMG-PONIES!', 'Missing']);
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

test('preview sends the upstream notification over the actual bus contract', async () => {
	const calls = [];
	const bus = { call: async (...args) => { calls.push(args); return [42]; } };
	assert.equal(await previewNotification(bus), 42);
	assert.deepEqual(calls[0], ['org.freedesktop.Notifications', '/org/freedesktop/Notifications', 'org.freedesktop.Notifications', 'Notify', 'susssasa{sv}i',
		['Xfce4-notifyd settings', 0, 'org.xfce.notification', 'Notification Preview', 'This is what notifications will look like', ['button', 'Button'], [], -1]]);
});
