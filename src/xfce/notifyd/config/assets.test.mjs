import test from 'node:test';
import assert from 'node:assert/strict';
import { ConfigAssets, iconCachePath, themedFallbacks } from './assets.ts';
import { formatTimestamp } from './timestamp.ts';

test('history cache uses upstream icon path, resolves guest files and releases leases', async () => {
	const root = '/home/u/.cache/xfce4/notifyd/icons';
	const files = new Set([root + '/hash.png', root + '/other.png']);
	const release = [], deletes = [], lookups = [];
	const fs = {
		stat: async p => { if (!files.has(p)) throw Error('ENOENT'); return { directory: false, size: 250000 }; },
		openUrl: async p => ({ url: 'blob:' + p, releaseId: p }),
		releaseUrl: p => release.push(p),
		readDir: async p => p === root ? [...files].map(p => p.split('/').at(-1)) : [],
		unlink: async p => { deletes.push(p); files.delete(p); },
	};
	const assets = new ConfigAssets({ env: { HOME: '/home/u' }, fs,
		icons: { lookup: async (name, size, scale) => { lookups.push([name,size,scale]); return { url: 'icon:' + name }; } },
		display: { activeMonitor: () => 'a', monitors: () => [{ id: 'a', scale: 2 }] },
		garcon: { listApplications: async () => [] } });
	assert.equal(iconCachePath({ HOME: '/home/u' }), root);
	const entry = { iconId: 'hash', appId: 'app', isRead: false };
	assert.deepEqual(await assets.history(entry), { iconUrl: 'blob:' + root + '/hash.png', unreadUrl: 'icon:org.xfce.notification.unread-emblem-symbolic' });
	assert.deepEqual(lookups[0], ['org.xfce.notification.unread-emblem-symbolic', 24, 2]);
	assert.equal(await assets.cacheSize(), '2 icons / 0.5 MB');
	await assets.clearCache();
	assert.deepEqual(deletes, [root + '/hash.png', root + '/other.png', root]);
	assert.deepEqual(release, [root + '/hash.png']);
	assets.dispose();
	assert.equal(release.length, 1);
});

test('C locale timestamp matches GLib format and guest timezone, microseconds and relative boundary', () => {
	const stamp = BigInt(Date.UTC(2026, 0, 2, 3, 4, 5)) * 1000n + 123456n;
	assert.equal(formatTimestamp(stamp, 'locale-default', '', 'UTC', 'C'), 'Fri Jan \u20072 03:04:05 2026');
	assert.equal(formatTimestamp(stamp, 'iso8601', '', 'America/New_York', 'C'), '2026-01-01T22:04:05.123456-05');
	assert.equal(formatTimestamp(stamp, 'custom', '%a %H:%M:%S %f %:z', 'UTC'), 'Fri 03:04:05 123456 +00:00');
	assert.equal(formatTimestamp(stamp, 'relative-times', '', 'UTC', 'C', stamp + 60_000_000n), '1 minute ago');
});

test('known application icons follow the C lookup order with GThemedIcon default fallbacks', async () => {
	assert.deepEqual(themedFallbacks('org-gnome-Terminal'), ['org-gnome-Terminal', 'org-gnome', 'org', 'org-gnome-Terminal-symbolic', 'org-gnome-symbolic', 'org-symbolic']);
	const lookups = [];
	const known = new Set(['org-mozilla']);
	const assets = new ConfigAssets({ env: {}, fs: { stat: async () => { throw Error('ENOENT'); } },
		icons: { lookup: async name => { lookups.push(name); return known.has(name) ? { url: 'icon:' + name } : undefined; } },
		display: { activeMonitor: () => 'a', monitors: () => [] } });
	assert.equal(await assets.application('org.Mozilla.firefox', '/missing.png'), 'icon:org-mozilla');
	assert.deepEqual(lookups.slice(0, 3), ['org.Mozilla.firefox', 'org.Mozilla.firefox-symbolic', 'org-Mozilla-firefox']);
	assert.equal(lookups.at(-1), 'org-mozilla');
});

// Expected strings from GLib gdatetime.c and the host GLib oracle; the
// pinned source has the same format_z, format_number and directive rules.
test('GLib custom directives, ISO week boundaries, invalid directives and second offsets', () => {
	const stamp = BigInt(Date.UTC(2026, 0, 2, 3, 4, 5)) * 1000n + 123456n;
	assert.equal(formatTimestamp(stamp, 'custom', '%G-W%V-%u %g %h %r %k %l', 'UTC'), '2026-W01-5 26 Jan 03:04:05 AM \u20073 \u20073');
	assert.equal(formatTimestamp(stamp, 'custom', '%-d %_d %0e %^b %#p %Ec %Od', 'UTC'), '2  2 02 JAN am Fri Jan \u20072 03:04:05 2026 02');
	assert.equal(formatTimestamp(stamp, 'custom', '%z %:z %::z %:::z', '+05:30:45'), '+0530 +05:30 +05:30:45 +05:30:45');
	assert.equal(formatTimestamp(stamp, 'iso8601', '', '+05:30:45'), '2026-01-02T08:34:50.123456+05:30:45');
	assert.equal(formatTimestamp(-1n, 'custom', '%F %T.%f %s %G-W%V-%u', 'UTC'), '1969-12-31 23:59:59.999999 -1 1970-W01-3');
	assert.equal(formatTimestamp(-62135596800000000n, 'iso8601', '', 'UTC'), '0001-01-01T00:00:00Z');
	assert.equal(formatTimestamp(stamp, 'custom', 'invalid %D', 'UTC'), null);
	assert.equal(formatTimestamp(stamp, 'custom', 'abc%', 'UTC'), 'abc');
	assert.equal(formatTimestamp(-1n, 'relative-times', '', 'UTC', 'C', 0n), '1 second ago');
});

test('Emscripten musl keeps C time formatting under non-C locale names', () => {
	const stamp = 1767323045123456n;
	for (const locale of ['C', 'C.UTF-8', 'de_DE.UTF-8', 'fr_FR.UTF-8']) {
		assert.equal(formatTimestamp(stamp, 'custom', '%c|%r|%Ob|%Ec|%Z', '-05', locale), 'Thu Jan \u20071 22:04:05 2026|10:04:05 PM|Jan|Thu Jan \u20071 22:04:05 2026|-05');
		assert.equal(formatTimestamp(stamp, 'custom', '%Z', '+00:00', locale), '+00:00');
	}
});
