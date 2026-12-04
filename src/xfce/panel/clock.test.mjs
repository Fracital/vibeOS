import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
	ClockTime, ClockTimeTimeout, ClockTimers, intervalFromFormat, guestLocalTimezone, guestLocalZone, resolveTimeZone,
	dateTimeAt, dateTimeFormat, utcZone, localeFromEnv, CLOCK_INTERVAL_SECOND, CLOCK_INTERVAL_MINUTE,
} from './plugins/clock/clock-time.ts';
import { ClockPlugin, ClockMode, shellParseArgv, findProgramInPath, modeActive, tzMatch, clockProperties } from './plugins/clock/clock.ts';
import { DigitalLayout, pangoMarkupValid } from './plugins/clock/clock-digital.ts';
import { ClockSleepMonitor, ClockSleepDBusMonitor, ClockSleepHostMonitor, clockSleepMonitorCreate } from './plugins/clock/clock-sleep-monitor.ts';
import { analogAngles } from './plugins/clock/clock-analog.ts';
import { binaryRects, BinaryMode, binaryWidthForHeight } from './plugins/clock/clock-binary.ts';
import { lcdGlyphs, lcdRatio, lcdWidthForHeight, lcdHeightForWidth } from './plugins/clock/clock-lcd.ts';

const at = iso => new Date(iso);
const utc = (iso, format, locale = 'C') => new ClockTime(utcZone, locale, () => at(iso)).strdupStrftime(format);
const quiet = fn => { const warn = console.warn; console.warn = () => {}; try { return fn(); } finally { console.warn = warn; } };
const plugin = (properties = {}, options = {}) => new ClockPlugin({ timezone: '', ...properties }, {
	now: () => at('2026-11-25T20:56:12.345Z'), sleepMonitor: null, ...options,
});
const tzif = new Uint8Array(44).fill(0); tzif.set([84, 90, 105, 102]);

test('g_date_time_format conversions, padding and modifiers in the C locale', () => {
	const iso = '2026-11-05T08:06:02.345Z';
	assert.equal(utc(iso, '%Y-%m-%d %R'), '2026-11-05 08:06');
	assert.equal(utc(iso, '%A %d %B %Y'), 'Thursday 05 November 2026');
	assert.equal(utc(iso, '%a %b %h'), 'Thu Nov Nov');
	// %e, %k and %l pad with U+2007 FIGURE SPACE, %_ with a space, %- not at all
	assert.equal(utc(iso, '%e|%k|%l|%_d|%-d|%-H'), '\u20075|\u20078|\u20078| 5|5|8');
	assert.equal(utc(iso, '%I:%M %p|%P|%^P|%#p'), '08:06 AM|am|AM|am');
	assert.equal(utc(iso, '%c'), 'Thu Nov \u20075 08:06:02 2026');
	assert.equal(utc(iso, '%x|%X|%r'), '11/05/26|08:06:02|08:06:02 AM');
	assert.equal(utc(iso, '%j|%u|%w|%C|%y|%G|%g|%V'), '309|4|4|20|26|2026|26|45');
	assert.equal(utc(iso, '%F %T %f %s'), '2026-11-05 08:06:02 345000 ' + Math.floor(at(iso).getTime() / 1000));
	assert.equal(utc(iso, '%z %:z %::z %:::z %Z'), '+0000 +00:00 +00:00:00 +00 UTC');
	assert.equal(utc(iso, '%^a %^B'), 'THU NOVEMBER');
	assert.equal(utc(iso, 'Week %V'), 'Week 45');
	assert.equal(utc(iso, '100%%'), '100%');
	// a trailing % ends the format; unknown or unsupported conversions fail
	assert.equal(utc(iso, 'at %R%'), 'at 08:06');
	assert.equal(utc(iso, '%Q'), null);
	assert.equal(utc(iso, '%N'), null);
	assert.equal(utc(iso, '%D'), null);
	assert.equal(utc(iso, '%:H'), null);
	assert.equal(utc(iso, '%-'), null);
	// an empty result is a failed specifier for clock_time_strdup_strftime
	assert.equal(utc(iso, ''), null);
	assert.equal(dateTimeFormat(dateTimeAt(at(iso), utcZone), ''), '');
	// ISO week years differ from calendar years at the boundary
	assert.equal(utc('2027-01-01T12:00:00Z', '%G-W%V-%u'), '2026-W53-5');
});

test('clock time zones: constant offsets, tz database zones and the local zone', () => {
	const date = at('2026-11-25T20:56:12Z');
	assert.equal(new ClockTime(utcZone, 'C', () => date).strdupStrftime('%R'), '20:56');
	const time = new ClockTime(utcZone, 'C', () => date);
	let changed = 0;
	time.connect('time-changed', () => changed++);
	time.timezone = 'America/New_York';
	assert.equal(time.strdupStrftime('%R %z %Z'), '15:56 -0500 EST');
	time.timezone = '+05:30';
	assert.equal(time.strdupStrftime('%R %:z'), '02:26 +05:30');
	// an identifier GLib cannot resolve falls back to UTC
	time.timezone = 'not-a-zone';
	assert.equal(time.strdupStrftime('%R'), '20:56');
	time.timezone = '';
	assert.equal(time.timezone, '');
	assert.equal(changed, 4);
	// setting the same name does not emit
	time.timezone = '';
	assert.equal(changed, 4);
	assert.equal(intervalFromFormat('%R'), CLOCK_INTERVAL_MINUTE);
	assert.equal(intervalFromFormat('%T'), CLOCK_INTERVAL_SECOND);
	assert.equal(intervalFromFormat(''), CLOCK_INTERVAL_MINUTE);
	assert.equal(intervalFromFormat('%'), CLOCK_INTERVAL_MINUTE);
	assert.equal(localeFromEnv({ LANG: 'C.UTF-8' }), 'C');
	assert.equal(localeFromEnv({ LANG: 'de_DE.UTF-8', LC_TIME: 'fr_FR.UTF-8' }), 'fr-FR');
});

test('guest zoneinfo decides g_time_zone_new_identifier and the local zone', async () => {
	const files = { '/usr/share/zoneinfo/Europe/Paris': tzif, '/etc/localtime': tzif, '/opt/zones/Asia/Tokyo': tzif };
	const fs = { readFile: async path => { if (files[path]) return files[path]; throw Error('ENOENT'); }, readlink: async () => '../usr/share/zoneinfo/Europe/Paris' };
	assert.deepEqual(await resolveTimeZone('Europe/Paris', {}, fs), { kind: 'iana', id: 'Europe/Paris' });
	// no TZif file in the guest: NULL, which the clock turns into UTC
	assert.equal(await resolveTimeZone('America/New_York', {}, fs), undefined);
	assert.deepEqual(await resolveTimeZone('Asia/Tokyo', { TZDIR: '/opt/zones' }, fs), { kind: 'iana', id: 'Asia/Tokyo' });
	assert.deepEqual(await resolveTimeZone('UTC', {}, {}), utcZone);
	assert.deepEqual(await resolveTimeZone('-03', {}, {}), { kind: 'offset', seconds: -10800, name: '-03' });
	assert.deepEqual(await resolveTimeZone('EST5EDT', {}, {}), { kind: 'iana', id: 'EST5EDT' });
	assert.equal(await guestLocalTimezone({}, {}), 'UTC');
	assert.equal(await guestLocalTimezone({}, fs), 'Europe/Paris');
	assert.equal(await guestLocalTimezone({ TZ: 'Europe/Paris' }, fs), 'Europe/Paris');
	assert.equal(await guestLocalTimezone({ TZ: 'America/New_York' }, fs), 'UTC');
	assert.equal(await guestLocalTimezone({ TZ: 'not-a-zone' }, fs), 'UTC');
	assert.equal(await guestLocalTimezone({}, { readlink: async () => { throw Error('ENOENT'); } }), 'UTC');
	assert.deepEqual(await guestLocalZone({ TZ: ':Europe/Paris' }, fs), { kind: 'iana', id: 'Europe/Paris' });
});

test('ClockTimeTimeout syncs to the next minute, then runs every minute', t => {
	t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: at('2026-11-25T20:56:12.345Z').getTime() });
	const time = new ClockTime(utcZone, 'C', () => new Date());
	const ticks = [];
	const timeout = new ClockTimeTimeout(CLOCK_INTERVAL_MINUTE, time, undefined, () => ticks.push(time.strdupStrftime('%T')));
	assert.deepEqual(ticks, ['20:56:12']);
	t.mock.timers.tick(47999);
	assert.equal(ticks.length, 1);
	t.mock.timers.tick(1);
	assert.deepEqual(ticks, ['20:56:12', '20:57:00']);
	t.mock.timers.tick(60000);
	assert.deepEqual(ticks.at(-1), '20:58:00');
	// switching to seconds aligns to the next whole second
	timeout.setInterval(CLOCK_INTERVAL_SECOND);
	assert.equal(ticks.at(-1), '20:58:00');
	t.mock.timers.tick(1000);
	t.mock.timers.tick(1000);
	assert.equal(ticks.at(-1), '20:58:02');
	timeout.free();
	const count = ticks.length;
	t.mock.timers.tick(5000);
	assert.equal(ticks.length, count);
});

test('ClockTimeTimeout resyncs when it drifts and when the sleep monitor wakes', t => {
	let skew = 0;
	t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: at('2026-11-25T20:56:00Z').getTime() });
	const time = new ClockTime(utcZone, 'C', () => new Date(Date.now() + skew));
	const monitor = new ClockSleepMonitor();
	const ticks = [];
	const timeout = new ClockTimeTimeout(CLOCK_INTERVAL_MINUTE, time, monitor, () => ticks.push(time.strdupStrftime('%T')));
	t.mock.timers.tick(60000);
	assert.equal(ticks.at(-1), '20:57:00');
	// the clock fell behind: the running timeout sees second != 0 and restarts
	skew = 3000;
	t.mock.timers.tick(60000);
	assert.equal(ticks.at(-1), '20:58:03');
	t.mock.timers.tick(57000);
	assert.equal(ticks.at(-1), '20:59:00');
	monitor.emit('woke-up');
	assert.equal(ticks.at(-1), '20:59:00');
	assert.equal(ticks.length, 5);
	assert.ok(timeout.running);
	timeout.free();
});

test('ClockTimers hold sources until start and drop them on dispose', t => {
	t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
	const timers = new ClockTimers(false);
	let fired = 0;
	timers.setTimeout(() => fired++, 100);
	t.mock.timers.tick(200);
	assert.equal(fired, 0);
	timers.start();
	t.mock.timers.tick(0);
	assert.equal(fired, 1);
	timers.setTimeout(() => fired++, 100);
	timers.dispose();
	t.mock.timers.tick(200);
	assert.equal(fired, 1);
	assert.equal(timers.pending, 0);
});

test('sleep monitors: PrepareForSleep(false) and host clock jumps emit woke-up', t => {
	const dbus = new ClockSleepDBusMonitor();
	let woke = 0;
	dbus.connect('woke-up', () => woke++);
	dbus.onPrepareSleepSignal({ member: 'PrepareForSleep', signature: 'b', args: [true] });
	dbus.onPrepareSleepSignal({ member: 'PrepareForSleep', signature: 'b', args: [false] });
	dbus.onPrepareSleepSignal({ member: 'SessionNew', signature: 'b', args: [false] });
	const critical = [];
	dbus.onPrepareSleepSignal({ member: 'PrepareForSleep', signature: 's', args: ['x'] }, message => critical.push(message));
	assert.equal(woke, 1);
	assert.deepEqual(critical, ['unexpected format string: (s)']);
	const debug = [];
	dbus.proxyReady('org.freedesktop.ConsoleKit', null, () => () => {}, message => debug.push(message));
	assert.equal(dbus.proxy, undefined);
	dbus.proxyReady('org.freedesktop.login1', ':1.4', () => () => {}, message => debug.push(message));
	dbus.proxyReady('org.freedesktop.ConsoleKit', ':1.5', () => () => {}, message => debug.push(message));
	assert.equal(dbus.proxy.name, 'org.freedesktop.login1');
	assert.deepEqual(debug, ['d-bus service org.freedesktop.ConsoleKit not active', 'keeping proxy for org.freedesktop.login1', 'dropping proxy for org.freedesktop.ConsoleKit']);
	dbus.finalize();

	t.mock.timers.enable({ apis: ['setInterval'] });
	let wall = 1000, mono = 0;
	const host = new ClockSleepHostMonitor(() => wall, () => mono, 5000, 2000);
	let hostWoke = 0;
	host.connect('woke-up', () => hostWoke++);
	host.start();
	wall += 5000; mono += 5000;
	t.mock.timers.tick(5000);
	assert.equal(hostWoke, 0);
	wall += 3600000; mono += 5000;
	t.mock.timers.tick(5000);
	assert.equal(hostWoke, 1);
	host.finalize();
	assert.equal(clockSleepMonitorCreate({}, [() => undefined]), undefined);
	assert.ok(clockSleepMonitorCreate({}, [() => undefined, () => new ClockSleepMonitor()]) instanceof ClockSleepMonitor);
});

test('clock plugin binds xfconf values in order with the upstream defaults', () => {
	const clock = plugin({ timezone: 'UTC' });
	assert.equal(clock.mode, ClockMode.Digital);
	assert.deepEqual(clock.snapshot().labels.map(label => label.text), ['2026-11-25', '20:56']);
	assert.deepEqual(clock.snapshot().labels.map(label => label.font), ['Sans Regular 8', 'Sans Regular 8']);
	clock.clock.set('digital-layout', DigitalLayout.TimeDate);
	assert.deepEqual(clock.snapshot().labels.map(label => label.text), ['20:56', '2026-11-25']);
	clock.clock.set('digital-layout', DigitalLayout.Date);
	assert.deepEqual(clock.snapshot().labels.map(label => label.text), ['2026-11-25']);
	// a format that fails or is not Pango markup keeps the last text
	clock.clock.set('digital-layout', DigitalLayout.Time);
	clock.clock.set('digital-time-format', '%Q');
	assert.deepEqual(clock.snapshot().labels.map(label => label.text), ['20:56']);
	clock.clock.set('digital-time-format', '<b>%H</b>');
	assert.deepEqual(clock.snapshot().labels.map(label => label.text), ['<b>20</b>']);
	clock.clock.set('digital-time-format', '<x>%H');
	assert.deepEqual(clock.snapshot().labels.map(label => label.text), ['<b>20</b>']);
	assert.deepEqual(clock.values(), {
		mode: 2, 'tooltip-format': '%A %d %B %Y', command: '', 'show-week-numbers': true, 'rotate-vertically': true,
		'time-config-tool': 'time-admin', timezone: 'UTC', 'digital-layout': 3, 'digital-date-font': 'Sans Regular 8',
		'digital-date-format': '%Y-%m-%d', 'digital-time-font': 'Sans Regular 8', 'digital-time-format': '<x>%H',
	});
	clock.dispose();
	// out of range values are rejected by the GParamSpec, as g_object_set does
	quiet(() => {
		const invalid = plugin({ mode: 5, fuzziness: 3 });
		assert.equal(invalid.mode, ClockMode.Digital);
		invalid.dispose();
	});
	const fuzzy = plugin({ mode: ClockMode.Fuzzy, timezone: 'UTC' });
	assert.deepEqual(fuzzy.snapshot().labels, [{ text: 'five to nine', markup: false }]);
	fuzzy.clock.set('fuzziness', 2);
	assert.equal(fuzzy.snapshot().labels[0].text, 'Evening');
	fuzzy.dispose();
});

test('clock modes keep their own init defaults for shared property names', () => {
	const lcd = plugin({ mode: ClockMode.Lcd });
	assert.deepEqual(lcd.clock.values(), { 'show-seconds': false, 'show-military': true, 'show-meridiem': false, 'flash-separators': false, 'show-inactive': false });
	assert.equal(lcd.clock.timeout.interval, CLOCK_INTERVAL_MINUTE);
	lcd.clock.set('flash-separators', true);
	assert.equal(lcd.clock.timeout.interval, CLOCK_INTERVAL_SECOND);
	lcd.dispose();
	const binary = plugin({ mode: ClockMode.Binary, 'show-seconds': true });
	assert.deepEqual(binary.clock.values(), { 'show-seconds': true, 'binary-mode': 0, 'show-inactive': true, 'show-grid': false });
	assert.equal(binary.clock.timeout.interval, CLOCK_INTERVAL_SECOND);
	assert.equal(binary.snapshot().graphic.inactive, true);
	binary.dispose();
	const analog = plugin({ mode: ClockMode.Analog, 'show-military': true });
	assert.deepEqual(analog.clock.values(), { 'show-seconds': false, 'show-military': true });
	assert.equal(analog.snapshot().graphic.military, true);
	// switching mode destroys the old clock and its timeout
	const old = analog.clock;
	analog.set('mode', ClockMode.Digital);
	assert.notEqual(analog.clock, old);
	assert.equal(old.timeout.running, false);
	analog.dispose();
	assert.equal(clockProperties.fuzziness.max, 2);
});

test('digital-format from 4.10 migrates to a time only layout and is written back', () => {
	const writes = [];
	const legacy = plugin({ 'digital-format': '%T', timezone: 'UTC' }, { persist: (key, value) => writes.push([key, value]) });
	assert.deepEqual(legacy.snapshot().labels.map(label => label.text), ['20:56:12']);
	// g_object_thaw_notify dispatches the queued notifications last first
	assert.deepEqual(writes, [['digital-time-format', '%T'], ['digital-layout', 3]]);
	assert.equal(legacy.clock.timeout.interval, CLOCK_INTERVAL_SECOND);
	legacy.dispose();
	const migrated = plugin({ 'digital-format': '%T', 'digital-layout': 0 }, { persist: (key, value) => writes.push([key, value]) });
	assert.equal(migrated.clock.layout, DigitalLayout.DateTime);
	assert.equal(writes.length, 2);
	migrated.dispose();
});

test('an xfconf change of a bound property reaches the clock as set_property, without a write back', () => {
	const writes = [];
	const clock = plugin({ timezone: 'UTC' }, { persist: (key, value) => writes.push([key, value]) });
	assert.equal(clock.xfconfChanged('digital-time-format', '23:32'), true);
	assert.equal(clock.xfconfChanged('digital-date-format', '2026-12-02'), true);
	assert.deepEqual(clock.snapshot().labels.map(label => label.text), ['2026-12-02', '23:32']);
	assert.equal(clock.xfconfChanged('tooltip-format', '%H'), true);
	assert.equal(clock.tooltipFormat, '%H');
	assert.equal(clock.xfconfChanged('timezone', 'UTC'), true);
	// a property of another mode is kept for that mode; a reset keeps the value
	assert.equal(clock.xfconfChanged('show-seconds', true), true);
	assert.equal(clock.xfconfChanged('digital-time-format', undefined), true);
	assert.deepEqual(clock.snapshot().labels.map(label => label.text), ['2026-12-02', '23:32']);
	assert.equal(clock.xfconfChanged('not-a-clock-property', 1), false);
	assert.deepEqual(writes, []);
	clock.set('mode', ClockMode.Binary);
	assert.equal(clock.clock.get('show-seconds'), true);
	// the object to channel direction still writes a change the object makes
	clock.set('mode', ClockMode.Digital);
	assert.deepEqual(writes.map(([key]) => key), ['mode', 'mode']);
	clock.dispose();
});

test('vertical panels rotate labels only with rotate-vertically', () => {
	const vertical = plugin({}, { panelMode: 1 });
	assert.equal(vertical.clock.angle, 270);
	assert.equal(vertical.clock.containerOrientation, 'vertical');
	assert.equal(vertical.getRequestMode(), 'height-for-width');
	vertical.dispose();
	const upright = plugin({ 'rotate-vertically': false }, { panelMode: 1 });
	assert.equal(upright.clock.angle, 0);
	upright.dispose();
	const deskbar = plugin({}, { panelMode: 2 });
	assert.equal(deskbar.clock.angle, 0);
	assert.equal(deskbar.clock.containerOrientation, 'vertical');
	deskbar.modeChanged(0);
	assert.equal(deskbar.clock.containerOrientation, 'horizontal');
	deskbar.dispose();
});

test('the tooltip runs only while the pointer is over the clock', async t => {
	t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: at('2026-11-25T20:56:12Z').getTime() });
	const states = [];
	const clock = new ClockPlugin({ 'tooltip-format': '<b>%T</b>' }, { now: () => new Date(), sleepMonitor: null, update: state => states.push(state) });
	clock.start();
	assert.equal(clock.snapshot().tooltip, null);
	await clock.event('enter');
	assert.equal(clock.tooltipTimeout.interval, CLOCK_INTERVAL_SECOND);
	await Promise.resolve();
	assert.equal(states.at(-1).tooltip, '<b>20:56:12</b>');
	t.mock.timers.tick(1000);
	await Promise.resolve();
	assert.equal(states.at(-1).tooltip, '<b>20:56:13</b>');
	await clock.event('leave');
	assert.equal(clock.tooltipTimeout, undefined);
	t.mock.timers.tick(5000);
	await Promise.resolve();
	assert.equal(clock.snapshot().tooltip, '<b>20:56:13</b>');
	clock.dispose();
});

test('a click runs the command line in the guest and reports failures', async () => {
	const spawned = [], messages = [];
	const options = { spawn: async argv => { spawned.push(argv); if (argv[0] === 'missing') throw Error('No such file'); }, message: message => messages.push(message) };
	const calendar = plugin({}, options);
	assert.equal(await calendar.buttonPressEvent(1), 'calendar');
	assert.equal(await calendar.buttonPressEvent(2), 'calendar');
	assert.equal(await calendar.buttonPressEvent(1, '2press'), 'handled');
	assert.equal(await calendar.buttonPressEvent(3), 'pass');
	calendar.dispose();
	const command = plugin({ command: 'orage --toggle "my calendar"' }, options);
	assert.equal(command.snapshot().command, 'orage --toggle "my calendar"');
	assert.equal(await command.buttonPressEvent(2), 'handled');
	assert.deepEqual(spawned, [['orage', '--toggle', 'my calendar']]);
	command.set('command', 'missing');
	await command.event('button-press', 1);
	command.set('command', 'unterminated "quote');
	await command.event('button-press', 1);
	assert.deepEqual(messages.map(message => message.primary), ['Failed to execute clock command', 'Failed to execute clock command']);
	assert.equal(messages[0].secondary, 'No such file');
	command.dispose();
});

test('Time settings follows the configuration tool on the guest PATH', async () => {
	const fs = { stat: async path => { if (path === '/usr/bin/time-admin' || path === '/usr/local/bin/xfce4-time') return { directory: false, executable: true }; if (path === '/usr/bin') return { directory: true }; throw Error('ENOENT'); } };
	assert.equal(await findProgramInPath('time-admin', { PATH: '/usr/local/bin:/usr/bin' }, fs), '/usr/bin/time-admin');
	assert.equal(await findProgramInPath('/usr/bin/time-admin', {}, fs), '/usr/bin/time-admin');
	assert.equal(await findProgramInPath('absent', {}, fs), undefined);
	const spawned = [], messages = [];
	const services = { env: { PATH: '/usr/local/bin:/usr/bin' }, fs: { ...fs, readDir: async () => [] }, launcher: { spawn: async argv => spawned.push(argv) } };
	const found = await ClockPlugin.create(services, {}, { sleepMonitor: null });
	assert.deepEqual(found.snapshot().timeConfig, { sensitive: true, tooltip: null });
	await found.event('time-settings');
	assert.deepEqual(spawned, [['time-admin']]);
	found.dispose();
	const missing = await ClockPlugin.create(services, { 'time-config-tool': 'gnome-control-center datetime' }, { sleepMonitor: null, message: message => messages.push(message) });
	assert.deepEqual(missing.snapshot().timeConfig, { sensitive: false, tooltip: 'Configuration tool not found, please set it in the settings dialog' });
	missing.dispose();
	const empty = await ClockPlugin.create(services, { 'time-config-tool': '' }, { sleepMonitor: null, message: message => messages.push(message) });
	assert.equal(empty.snapshot().timeConfig.sensitive, false);
	await empty.event('time-settings');
	assert.equal(messages[0].primary, 'Failed to execute command "".');
	empty.dispose();
});

test('the dialog zone list walks zoneinfo and the entry check wants a regular file', async () => {
	const tree = {
		'/usr/share/zoneinfo/': ['Europe', 'UTC', 'posix', 'right', 'zone.tab', 'Link'],
		'/usr/share/zoneinfo/Europe': ['Paris', 'Berlin'],
		'/usr/share/zoneinfo/posix': ['UTC'],
	};
	const dirs = new Set(['/usr/share/zoneinfo/Europe', '/usr/share/zoneinfo/posix', '/usr/share/zoneinfo/right', '/usr/share/zoneinfo/Link']);
	const fs = {
		readDir: async path => { if (tree[path]) return tree[path]; throw Error('ENOENT'); },
		stat: async path => { if (dirs.has(path)) return { directory: true }; if (path.includes('Missing')) throw Error('ENOENT'); return { directory: false, kind: 'regular' }; },
		lstat: async path => ({ directory: dirs.has(path) && path !== '/usr/share/zoneinfo/Link', symlink: path === '/usr/share/zoneinfo/Link' }),
	};
	const clock = plugin({}, { fs });
	assert.deepEqual((await clock.configureZoneinfoModel()).sort(), ['Europe/Berlin', 'Europe/Paris', 'UTC', 'zone.tab']);
	assert.equal(await clock.validateTimezone(''), true);
	assert.equal(await clock.validateTimezone('Europe/Paris'), true);
	assert.equal(await clock.validateTimezone('Europe'), false);
	assert.equal(await clock.validateTimezone('Europe/Missing'), false);
	const messages = [];
	const answering = plugin({}, { fs, message: message => messages.push(message) });
	await answering.event('validate-timezone', 'Europe/Missing');
	await answering.event('zoneinfo');
	assert.deepEqual(messages[0], { kind: 'timezone-valid', text: 'Europe/Missing', regular: false });
	assert.equal(messages[1].kind, 'zoneinfo');
	assert.ok(tzMatch('paris', 'Europe/Paris'));
	assert.ok(tzMatch('pe/pa', 'Europe/Paris'));
	assert.ok(!tzMatch('berlin', 'Europe/Paris'));
	// both sides are decomposed, so an unaccented key misses an accented name
	assert.ok(tzMatch('S\u00e3o', 'America/S\u00e3o_Paulo'));
	assert.ok(!tzMatch('sao', 'America/S\u00e3o_Paulo'));
	clock.dispose();
	answering.dispose();
});

test('properties dialog shows the mode widgets of clock_plugin_configure_plugin_mode_changed', () => {
	const names = ['show-seconds', 'binary-box', 'show-military', 'flash-separators', 'show-meridiem', 'digital-layout', 'digital-date-format', 'digital-time-format', 'digital-date-font', 'digital-time-font', 'fuzziness', 'show-inactive', 'show-grid'];
	const shown = mode => names.filter((_, i) => modeActive(mode) & (1 << (i + 1)));
	assert.deepEqual(shown(ClockMode.Analog), ['show-seconds', 'show-military']);
	assert.deepEqual(shown(ClockMode.Binary), ['show-seconds', 'binary-box', 'show-inactive', 'show-grid']);
	assert.deepEqual(shown(ClockMode.Digital), ['digital-layout', 'digital-date-format', 'digital-time-format', 'digital-date-font', 'digital-time-font']);
	assert.deepEqual(shown(ClockMode.Fuzzy), ['fuzziness']);
	assert.deepEqual(shown(ClockMode.Lcd), ['show-seconds', 'show-military', 'flash-separators', 'show-meridiem', 'show-inactive']);
});

test('g_shell_parse_argv and Pango markup acceptance', () => {
	assert.deepEqual(shellParseArgv("a 'b c' \"d \\\"e\\\"\" f\\ g # comment"), ['a', 'b c', 'd "e"', 'f g']);
	assert.throws(() => shellParseArgv('   '), /empty/);
	assert.throws(() => shellParseArgv('a "b'), /quote/);
	assert.ok(pangoMarkupValid('<b>20</b>:<span foreground="red">56</span> &amp;'));
	assert.ok(!pangoMarkupValid('<b>20'));
	assert.ok(!pangoMarkupValid('a & b'));
	assert.ok(!pangoMarkupValid('<blink>x</blink>'));
});

test('graphic clock modes use upstream angles, bit geometry, sizes and LCD digit sequence', () => {
	const time = { hour: 13, minute: 5, second: 30 };
	assert.ok(Math.abs(analogAngles(time, false).hour - (Math.PI - Math.PI / 6 * (1 + 5 / 60))) < 1e-12);
	assert.equal(analogAngles(time, false).second, 0);
	assert.equal(binaryRects({ hour: 0, minute: 1, second: 0 }, BinaryMode.Decimal, false, false, false, 21, 21).length, 1);
	assert.equal(binaryWidthForHeight(BinaryMode.Decimal, true, 26), 36);
	assert.equal(binaryWidthForHeight(BinaryMode.Sexagesimal, false, 100), 96);
	assert.equal(lcdRatio(true, true), 4.5);
	assert.equal(lcdWidthForHeight(false, false, 26), 60);
	assert.equal(lcdHeightForWidth(false, false, 100), 24);
	const glyphs = lcdGlyphs(time, { seconds: true, military: false, meridiem: true, flash: false, inactive: true }, 108, 24);
	assert.deepEqual(glyphs.map(g => g.value), [-1, 1, 1, 0, 5, 1, 3, 0, 11]);
	for (const mode of [0, 1, 4]) {
		const clock = plugin({ mode, timezone: 'UTC', 'show-seconds': true }, { now: () => at('2026-11-25T13:05:30Z') });
		assert.equal(clock.snapshot().graphic.time.hour, 13);
		assert.equal(clock.snapshot().graphic.seconds, true);
		clock.dispose();
	}
});

void mock;
