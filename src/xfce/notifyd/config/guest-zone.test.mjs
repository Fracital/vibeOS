import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { guestZoneInfoAt, guestLocalToUnix, loadGuestZone, parseGuestZone } from './guest-zone.ts';
import { formatTimestamp } from './timestamp.ts';

const archive = JSON.parse(readFileSync(new URL('../../../../wasm/xfce/vibeos-session-wasm/tzdata/zoneinfo.json', import.meta.url)));
const bytesFor = name => Buffer.from(archive.files[archive.zones[name]], 'base64');
const seconds = (year, month, day = 15) => Date.UTC(year, month - 1, day, 12) / 1000;
const cases = [
	// Results measured against the pinned WASM GLib GTimeZone oracle.
	['Europe/Paris', 1900, 1, 561, 'PMT', false],
	['Asia/Kolkata', 1900, 1, 19270, 'MMT', false],
	['Pacific/Chatham', 2050, 1, 49500, '+1345', true],
	['Australia/Lord_Howe', 2050, 7, 37800, '+1030', false],
	['Europe/Dublin', 2038, 1, 0, 'GMT', true],
	['Europe/Dublin', 2038, 11, 7200, 'GMT', true],
	['America/New_York', 2050, 7, -14400, 'EDT', true],
	['America/New_York', 2999, 7, -18000, 'EST', false],
	['Africa/Casablanca', 2026, 7, 3600, '+01', false],
];
test('guest TZif offsets, abbreviations and future rules follow the GLib WASM oracle', () => {
	for (const [name, year, month, offset, abbreviation, dst] of cases) {
		const zone = parseGuestZone(bytesFor(name));
		assert.deepEqual(guestZoneInfoAt(zone, seconds(year, month)), { offset, abbreviation, dst }, name + ' ' + year + '/' + month);
	}
});
test('TZif type changes at the exact transition instant', () => {
	const zone = parseGuestZone(bytesFor('America/New_York'));
	const at = Date.UTC(2026, 2, 8, 7) / 1000;
	assert.equal(guestZoneInfoAt(zone, at - 1).abbreviation, 'EST');
	assert.equal(guestZoneInfoAt(zone, at).abbreviation, 'EDT');
	assert.equal(formatTimestamp(BigInt(at) * 1000000n, 'custom', '%F %T %Z %:z', 'America/New_York', 'C', undefined, zone), '2026-03-08 03:00:00 EDT -04:00');
});
test('guest TZDIR, absolute/colon paths, and unloaded named-zone fallback', async () => {
	const paths = [];
	const fs = { readFile: async p => { paths.push(p); if (p.endsWith('Europe/Paris')) return bytesFor('Europe/Paris'); throw Error('ENOENT'); } };
	const local = await loadGuestZone(fs, { TZ: ':Europe/Paris', TZDIR: '/custom/zones' });
	assert.equal(local.timezone, ':Europe/Paris');
	assert.equal(formatTimestamp(1767323045123456n, 'custom', '%Z', local.timezone, 'C', undefined, local.zone), 'CET');
	assert.deepEqual(paths, ['/custom/zones/Europe/Paris']);
	await loadGuestZone(fs, { TZ: ':/absolute/Europe/Paris' });
	assert.equal(paths.at(-1), '/absolute/Europe/Paris');
	assert.deepEqual(await loadGuestZone(fs, { TZ: 'America/New_York' }), { timezone: 'UTC', zone: null });
	assert.deepEqual(await loadGuestZone(fs, { TZ: '+05:30:45' }), { timezone: '+05:30:45', zone: null });
	assert.throws(() => parseGuestZone(new Uint8Array(44)), /Invalid guest TZif/);
});

test('standalone POSIX month rules and fixed names do not require zone files', async () => {
	const fs = { readFile: async () => { throw Error('ENOENT'); } };
	const { zone } = await loadGuestZone(fs, { TZ: 'EST5EDT,M3.2.0,M11.1.0' });
	assert.equal(guestZoneInfoAt(zone, seconds(2026, 7)).abbreviation, 'EDT');
	assert.equal(guestZoneInfoAt(zone, seconds(2026, 1)).offset, -18000);
	assert.equal(guestLocalToUnix(zone, Date.UTC(2026, 2, 8, 2, 30) / 1000), Date.UTC(2026, 2, 8, 7) / 1000);
	assert.equal(guestLocalToUnix(zone, Date.UTC(2026, 10, 1, 1, 30) / 1000), Date.UTC(2026, 10, 1, 6, 30) / 1000);
	const fixed = await loadGuestZone(fs, { TZ: 'EST5' });
	assert.deepEqual(guestZoneInfoAt(fixed.zone, seconds(2026, 7)), { offset: -18000, abbreviation: 'EST', dst: false });
});
