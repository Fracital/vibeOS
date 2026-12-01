import assert from 'node:assert/strict';
import test from 'node:test';
import { migrateSettings, Urgency, CloseReason } from './xfce-notify-common.ts';
import { XfceNotifyWindow } from './xfce-notify-window.ts';

class FakeClock {
	now = 0;
	jobs = new Map();
	id = 0;
	set(fn, delay) {
		this.jobs.set(++this.id, { fn, at: this.now + delay });
		return this.id;
	}
	clear(id) {
		this.jobs.delete(id);
	}
	tick(ms) {
		const end = this.now + ms;
		while (true) {
			const next = [...this.jobs].sort((a, b) => a[1].at - b[1].at)[0];
			if (!next || next[1].at > end) break;
			this.now = next[1].at;
			this.jobs.delete(next[0]);
			next[1].fn();
		}
		this.now = end;
	}
}

function fixture(fade = true, slide = false) {
	const clock = new FakeClock();
	const closed = [];
	const actions = [];
	const opacity = [];
	const pixels = [];
	const window = new XfceNotifyWindow({
		closed: (reason) => closed.push(reason),
		actionInvoked: (action) => actions.push(action),
		opacity: (value) => opacity.push(value),
		slide: (value) => pixels.push(value),
	}, 0.9, fade, slide, clock, () => 100);
	return { window, clock, closed, actions, opacity, pixels };
}

test('settings migrations preserve existing enum nick and reset legacy settings', async () => {
	const values = new Map([
		['/log-max-size', 0], ['/primary-monitor', 1],
		['/notify-location', 3], ['/log-level', 'always'],
	]);
	const channel = {
		hasProperty: async (key) => values.has(key),
		getProperty: async (key, fallback) => values.get(key) ?? fallback,
		setProperty: async (key, value) => { values.set(key, value); },
		resetProperty: async (key) => { values.delete(key); },
	};
	await migrateSettings(channel);
	assert.equal(values.get('/log-max-size-enabled'), false);
	assert.equal(values.get('/log-max-size'), 1000);
	assert.equal(values.get('/show-notifications-on'), 'primary-monitor');
	assert.equal(values.has('/primary-monitor'), false);
	assert.equal(values.get('/notify-location'), 'bottom-right');
	assert.equal(values.get('/log-level'), 'always');
	const after = [...values];
	await migrateSettings(channel);
	assert.deepEqual([...values], after);
});

test('expiration reserves 800 ms for fade and closes once', () => {
	const f = fixture();
	f.window.setExpireTimeout(2000);
	f.window.realize();
	f.clock.tick(1200);
	assert.deepEqual(f.closed, []);
	f.clock.tick(799);
	assert.deepEqual(f.closed, []);
	f.clock.tick(1);
	assert.deepEqual(f.closed, [CloseReason.Expired]);
	assert.equal(f.clock.jobs.size, 0);
	f.window.buttonRelease();
	assert.equal(f.closed.length, 1);
});

test('pointer motion cancels fade and leave restarts full expiration', () => {
	const f = fixture(true, true);
	f.window.setExpireTimeout(2000);
	f.window.realize();
	f.clock.tick(1250);
	assert.ok(f.pixels.some((x) => x > 0));
	f.window.motionNotify();
	assert.equal(f.pixels.at(-1), 0);
	assert.equal(f.opacity.at(-1), 1);
	f.clock.tick(5000);
	assert.deepEqual(f.closed, []);
	f.window.enterLeave();
	f.clock.tick(2000);
	assert.deepEqual(f.closed, [CloseReason.Expired]);
});

test('critical and zero-timeout notifications do not expire', () => {
	const f = fixture();
	f.window.setUrgency(Urgency.Critical);
	f.window.realize();
	f.clock.tick(20000);
	assert.deepEqual(f.closed, []);
	f.window.setUrgency(Urgency.Normal);
	f.clock.tick(10000);
	assert.deepEqual(f.closed, [CloseReason.Expired]);
	const g = fixture();
	g.window.setExpireTimeout(0);
	g.window.realize();
	g.clock.tick(20000);
	assert.deepEqual(g.closed, []);
	g.window.buttonClicked('default');
	assert.deepEqual(g.actions, ['default']);
	assert.deepEqual(g.closed, [CloseReason.Dismissed]);
});

import { XfceNotifyDaemon } from './xfce-notify-daemon.ts';

async function daemonFixture(initial = [], options = {}, resetError = undefined) {
	const clock = new FakeClock();
	const settings = new Map(initial);
	const events = [];
	const log = [];
	const read = [];
	let changed;
	const channel = {
		hasProperty: async (key) => settings.has(key),
		getProperty: async (key, fallback) => settings.get(key) ?? fallback,
		setProperty: async (key, value) => { settings.set(key, value); },
		resetProperty: async (key) => { if (key === '/backlog' && resetError) throw resetError; settings.delete(key); },
		prefetch: async () => {},
		connect: (_, callback) => { changed = callback; return 1; },
		disconnect: () => { changed = undefined; },
	};
	const daemon = new XfceNotifyDaemon({
		settings: channel, clock, ...options,
		events: {
			show: (n, config) => events.push(['show', n.id, structuredClone(n.properties), config]),
			update: (n) => events.push(['update', n.id, structuredClone(n.properties)]),
			remove: (id) => events.push(['remove', id]),
			opacity: () => {},
			slide: () => {},
			closed: (id, reason) => events.push(['closed', id, reason]),
			actionInvoked: (id, action) => events.push(['action', id, action]),
			theme: (theme) => events.push(['theme', theme]),
			...(options.events ?? {}),
		},
		log: {
			insert: (entry) => { log.push(entry); return String(log.length); },
			truncate: () => {},
			markRead: (id) => read.push(id),
		},
	});
	await daemon.loadConfig();
	return {
		daemon, events, log, read, settings, clock,
		change: (key, value) => { settings.set(key, value); changed(channel, key, value); },
	};
}

test('fresh-profile missing backlog is a nonfatal startup cleanup', async () => {
	const error = Object.assign(new Error('Property does not exist'), { name: 'org.xfce.Xfconf.Error.PropertyNotFound' });
	const { daemon } = await daemonFixture([], {}, error);
	daemon.dispose();
	await assert.rejects(daemonFixture([], {}, new Error('disconnected')), /disconnected/);
});

const request = (overrides = {}) => ({
	appName: 'Test', replacesId: 0, appIcon: '', summary: 'Summary', body: 'Body',
	actions: [], hints: {}, expireTimeout: -1, ...overrides,
});

test('Notify allocates IDs, updates replacements and publishes action before closed', async () => {
	const f = await daemonFixture();
	const a = await f.daemon.notify(request({ actions: ['a', 'Run'] }));
	const b = await f.daemon.notify(request({ replacesId: a.id, summary: 'Updated', actions: ['b', 'Other', 'odd'] }));
	assert.equal(a.id, b.id);
	assert.equal(f.events.filter((e) => e[0] === 'show').length, 1);
	const update = f.events.find((e) => e[0] === 'update');
	assert.equal(update[2].summary, 'Updated');
	assert.deepEqual(update[2].actions.actions, [{ id: 'b', label: 'Other' }]);
	f.daemon.clickAction(a.id, 'a');
	f.daemon.clickAction(a.id, 'b');
	assert.deepEqual(f.events.slice(-3), [
		['action', a.id, 'b'], ['remove', a.id], ['closed', a.id, CloseReason.Dismissed],
	]);
	const c = await f.daemon.notify(request());
	await f.daemon.closeNotification(c.id);
	assert.deepEqual(f.events.at(-1), ['closed', c.id, CloseReason.Client]);
	f.daemon.dispose();
});

test('DND suppresses ordinary notifications, lets gauge and critical through, and clears active nonurgent', async () => {
	const f = await daemonFixture([['/do-not-disturb', true]]);
	const a = await f.daemon.notify(request());
	assert.equal(a.suppressed, true);
	const b = await f.daemon.notify(request({ hints: { urgency: { signature: 'y', value: 2 } } }));
	const c = await f.daemon.notify(request({ hints: { value: { signature: 'i', value: 42 } } }));
	assert.equal(b.suppressed, false);
	assert.equal(c.suppressed, false);
	f.change('/do-not-disturb', false);
	f.change('/do-not-disturb', true);
	assert.deepEqual(f.events.at(-1), ['closed', c.id, CloseReason.Unknown]);
	f.clock.tick(100000);
	assert.equal(f.events.some((e) => e[0] === 'closed' && e[1] === b.id), false);
	f.daemon.dispose();
});

test('denied critical, muted applications and expiry override respect settings', async () => {
	const f = await daemonFixture([
		['/applications/denied-critical-notifications', ['Denied']],
		['/applications/muted_applications', ['Denied']],
		['/expire-timeout', 3],
		['/expire-timeout-allow-override', false],
	]);
	const a = await f.daemon.notify(request({ appName: 'Denied', hints: { urgency: 2 } }));
	assert.equal(a.suppressed, true);
	const b = await f.daemon.notify(request({ appName: 'Allowed', expireTimeout: 0 }));
	assert.equal(f.events.find((e) => e[0] === 'show')[2].expireTimeout, 3000);
	f.clock.tick(3000);
	assert.deepEqual(f.events.at(-1), ['closed', b.id, CloseReason.Expired]);
	assert.deepEqual(f.settings.get('/applications/known_applications'), ['Allowed', 'Denied']);
	f.daemon.dispose();
});

test('history policy excludes transient, blocked and duplicate replacements', async () => {
	const f = await daemonFixture([['/notification-log', true], ['/log-level', 'always'],
		['/applications/excluded-from-log', ['Skip']]]);
	const a = await f.daemon.notify(request({ appIcon: 'test-icon' }));
	await f.daemon.notify(request({ appIcon: 'test-icon', replacesId: a.id }));
	await f.daemon.notify(request({ hints: { transient: false } }));
	await f.daemon.notify(request({ appName: 'Skip' }));
	assert.equal(f.log.length, 1);
	f.daemon.dismiss(a.id);
	assert.deepEqual(f.read, ['1']);
	f.daemon.dispose();
});

test('the icon cache gets the image-data hint as sent, and log-max-size is a signed int', async () => {
	const cached = [];
	const truncated = [];
	const f = await daemonFixture([['/notification-log', true], ['/log-level', 'always'], ['/log-max-size', 2147483648]], {
		cacheIcon: async (data) => { cached.push(data); return null; },
	});
	f.daemon.options.log.truncate = (n) => truncated.push(n);
	// a wrong-typed image-data shows no icon but is still hashed for the log
	const wrong = { signature: 's', value: 'not pixels' };
	await f.daemon.notify(request({ hints: { 'image-data': wrong } }));
	await f.daemon.notify(request({ summary: 'No image' }));
	assert.deepEqual(cached, [wrong, null]);
	assert.deepEqual(truncated, []);
	f.change('/log-max-size', 5);
	await f.daemon.notify(request({ summary: 'Third' }));
	assert.deepEqual(truncated, [5]);
	f.daemon.dispose();
});

test('concurrent requests serialize known application writes', async () => {
	const f = await daemonFixture();
	const result = await Promise.all(['Z', 'A', 'M'].map((appName) => f.daemon.notify(request({ appName }))));
	assert.deepEqual(result.map((r) => r.id), [1, 2, 3]);
	assert.deepEqual(f.settings.get('/applications/known_applications'), ['A', 'M', 'Z']);
	f.daemon.dispose();
});

import { placeNotificationWindow } from './xfce-notify-daemon.ts';
import { translateGeometry } from './xfce-notify-window.ts';
import { XfceNotifyLog } from './xfce-notify-log.ts';

test('placement uses upstream 16px spacing, column wrap and workarea origin', () => {
	const workarea = { x: 10, y: 30, width: 800, height: 300 };
	const first = placeNotificationWindow({ width: 200, height: 120 }, workarea, 2, []);
	assert.deepEqual(first, { x: 16, y: 16, width: 200, height: 120 });
	const second = placeNotificationWindow({ width: 220, height: 140 }, workarea, 2, [first]);
	assert.deepEqual(second, { x: 16, y: 152, width: 220, height: 140 });
	const third = placeNotificationWindow({ width: 200, height: 120 }, workarea, 2, [first, second]);
	assert.deepEqual(third, { x: 252, y: 16, width: 200, height: 120 });
	assert.deepEqual(translateGeometry(first, workarea, 2), { x: 594, y: 46, width: 200, height: 120 });
	assert.deepEqual(translateGeometry(first, workarea, 3), { x: 594, y: 194, width: 200, height: 120 });
	assert.deepEqual(translateGeometry(first, workarea, 4), { x: 426, y: 46, width: 200, height: 120 });
});

test('history queue, retry, unread and paging preserve write order', async () => {
	const rows = new Map();
	const signals = [];
	const errors = [];
	let busy = true;
	const storage = {
		readEntries: async () => structuredClone([...rows.values()]),
		apply: async (op) => {
			if (busy) { busy = false; throw Object.assign(new Error('busy'), { code: 'SQLITE_BUSY' }); }
			if (op.type === 'write') {
				rows.set(op.entry.id, op.entry);
				return true;
			}
			if (op.type === 'mark-read') {
				const changed = [...rows.values()].filter((row) => op.id === null || row.id === op.id);
				for (const row of changed) row.isRead = true;
				return changed.length > 0;
			}
			if (op.type === 'delete') {
				if (op.id !== null) return rows.delete(op.id);
				const had = rows.size > 0;
				rows.clear();
				return had;
			}
			if (op.type === 'truncate') {
				const ordered = [...rows.values()].sort((a, b) => a.timestamp > b.timestamp ? -1 : 1);
				for (const row of ordered.slice(op.count)) rows.delete(row.id);
				return ordered.length > op.count;
			}
		},
	};
	let seq = 0;
	let time = 0n;
	const log = new XfceNotifyLog(storage, (s) => signals.push(s), (e) => errors.push(e),
		() => ++time, () => String(++seq), () => 'UTC');
	const entry = { appId: 'Test', summary: 'Summary', body: 'Body', iconId: null,
		expireTimeout: 1000, actions: { idsAreIconNames: false, actions: [] } };
	const a = log.insert(entry);
	const b = log.insert(entry);
	const c = log.insert({ ...entry, appId: 'Other' });
	log.markRead(b);
	await log.flush();
	assert.deepEqual(errors, []);
	assert.deepEqual(signals.map((s) => s.member), ['RowAdded', 'RowAdded', 'RowAdded', 'RowChanged']);
	assert.deepEqual((await log.read(null, 10)).map((r) => r.id), [c, b, a]);
	assert.deepEqual((await log.read(c, 10)).map((r) => r.id), [b, a]);
	assert.deepEqual((await log.readUnread(null, 10)).map((r) => r.id), [c, a]);
	assert.equal(await log.hasUnreadMessages(), true);
	assert.equal(await log.countUnreadMessages(), 2);
	assert.deepEqual(await log.getAppIdCounts(), [['Test', 2], ['Other', 1]]);
	log.truncate(2);
	log.markAllRead();
	await log.flush();
	assert.equal(await log.get(a), undefined);
	assert.equal(await log.hasUnreadMessages(), false);
	log.delete(b);
	log.clear();
	await log.dispose();
	assert.equal(rows.size, 0);
	// mark-all-read emits nothing: upstream's g_signal_emitv rejects the
	// untyped id GValue (observed in the wasm differential, 2026-11-27).
	assert.deepEqual(signals.map((s) => s.member), ['RowAdded', 'RowAdded', 'RowAdded', 'RowChanged', 'Truncated', 'RowDeleted', 'Cleared']);
});

import { registerNotifyd } from './notifyd-bus.ts';
import { emitLogSignal } from './xfce-notify-daemon-log.ts';

function busFixture(failName) {
	const objects = new Map();
	const names = new Set();
	const signals = [];
	return {
		objects, names, signals,
		exportObject: (path, iface, handlers, options) => {
			const key = path + ':' + iface;
			objects.set(key, { handlers, options });
			return () => objects.delete(key);
		},
		requestName: async (name) => {
			if (failName === name) throw Error('already owned');
			names.add(name);
		},
		releaseName: async (name) => { names.delete(name); },
		emitSignal: (...args) => signals.push(args),
	};
}

test('bus export registers both names and types, emits suppression only after reply', async () => {
	const f = await daemonFixture([['/do-not-disturb', true]]);
	const bus = busFixture();
	let quit = false;
	const dispose = await registerNotifyd(bus, f.daemon, () => { quit = true; });
	assert.deepEqual([...bus.names], ['org.freedesktop.Notifications', 'org.xfce.Notifyd']);
	const { handlers, options } = bus.objects.get('/org/freedesktop/Notifications:org.freedesktop.Notifications');
	assert.equal(options.methods.Notify.inSignature, 'susssasa{sv}i');
	assert.equal(options.methods.Notify.outSignature, 'u');
	assert.deepEqual(handlers.GetServerInformation([]), ['Xfce Notify Daemon', 'Xfce', '0.9.7', '1.2']);
	assert.deepEqual(await handlers.Notify(['Test', 0, '', 'Summary', 'Body', [], [], -1]), [1]);
	assert.deepEqual(bus.signals, []);
	await new Promise((resolve) => setTimeout(resolve, 5));
	assert.deepEqual(bus.signals[0], [
		'/org/freedesktop/Notifications', 'org.freedesktop.Notifications', 'NotificationClosed', 'uu', [1, 4],
	]);
	const log = bus.objects.get('/org/xfce/Notifyd:org.xfce.Notifyd.Log');
	assert.equal(log.options.methods.List.outSignature, 'a(sxssssssa(ss)ib)');
	await assert.rejects(log.handlers.List(['', 20, false]), /Log is unavailable/);
	bus.objects.get('/org/xfce/Notifyd:org.xfce.Notifyd').handlers.Quit([]);
	assert.equal(quit, false);
	await new Promise((resolve) => setTimeout(resolve, 5));
	assert.equal(quit, true);
	await dispose();
	assert.equal(bus.names.size, 0);
	assert.equal(bus.objects.size, 0);
	f.daemon.dispose();
});

test('a suppressed Notify signals NotificationClosed before the idle RowAdded, as upstream', async () => {
	const rows = [];
	const storage = { readEntries: async () => [], apply: async (op) => { rows.push(op.type); return true; } };
	const bus = busFixture();
	const log = new XfceNotifyLog(storage, (s) => emitLogSignal(bus, s), () => {}, () => 1n, () => 'row-1', () => 'UTC');
	const f = await daemonFixture([['/do-not-disturb', true], ['/notification-log', true], ['/log-level', 'always']]);
	// the fixture's own recording log is replaced by the real queue
	f.daemon.options.log = log;
	const dispose = await registerNotifyd(bus, f.daemon, () => {}, log);
	const { handlers } = bus.objects.get('/org/freedesktop/Notifications:org.freedesktop.Notifications');
	assert.deepEqual(await handlers.Notify(['Test', 0, '', 'Quiet', 'Body', [], [], -1]), [1]);
	assert.deepEqual(bus.signals, []);
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.deepEqual(bus.signals.map((s) => s[2]), ['NotificationClosed', 'RowAdded', 'Truncated']);
	await dispose();
	await log.dispose();
	f.daemon.dispose();
});

test('failed second bus name acquisition rolls back exports and first name', async () => {
	const f = await daemonFixture();
	const bus = busFixture('org.xfce.Notifyd');
	await assert.rejects(registerNotifyd(bus, f.daemon, () => {}), /already owned/);
	assert.equal(bus.names.size, 0);
	assert.equal(bus.objects.size, 0);
	f.daemon.dispose();
});

import { pixbufFromImageData, pixbufToPng, iconFilePath } from './xfce-notify-log-util.ts';
import { inflateSync } from 'node:zlib';

test('image hints validate padded rows and encode the original RGB pixels', async () => {
	const pixels = [1, 2, 3, 0, 4, 5, 6];
	const pixbuf = pixbufFromImageData([1, 2, 4, false, 8, 3, pixels]);
	assert.ok(pixbuf);
	const png = Buffer.from(await pixbufToPng(pixbuf));
	assert.equal(png.readUInt32BE(16), 1);
	assert.equal(png.readUInt32BE(20), 2);
	assert.equal(png.toString('ascii', 37, 41), 'IDAT');
	assert.deepEqual([...inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)))], [0, 1, 2, 3, 0, 4, 5, 6]);
	assert.equal(pixbufFromImageData([1, 2, 4, false, 8, 3, [1]]), null);
	assert.equal(pixbufFromImageData([1, 1, 3, true, 8, 3, [1, 2, 3]]), null);
	assert.equal(pixbufFromImageData([1, 1, 3, false, 8, 3, [1, -1, 3]]), null);
	assert.equal(iconFilePath('file:///tmp/my%20icon.png'), '/tmp/my icon.png');
	assert.equal(iconFilePath('file://remote/tmp/icon.png'), null);
});

import { createWorker, selectMonitors } from './notifyd.worker.ts';

test('worker uses active/primary/all monitor modes, measures and closes through the bus', async () => {
	const primary = { id: 'primary', x: 0, y: 0, width: 800, height: 600, workarea: { x: 0, y: 40, width: 800, height: 560 }, scale: 1, primary: true };
	const secondary = { ...primary, id: 'second', primary: false, x: 800, workarea: { ...primary.workarea, x: 800 } };
	const monitors = [primary, secondary];
	assert.deepEqual(selectMonitors(monitors, 'second', 0), [secondary]);
	assert.deepEqual(selectMonitors(monitors, 'second', 1), [primary]);
	assert.deepEqual(selectMonitors(monitors, 'second', 2), monitors);
	const settings = new Map([['/show-notifications-on', 'all-monitors']]);
	const channel = {
		hasProperty: async key => settings.has(key),
		getProperty: async (key, fallback) => settings.get(key) ?? fallback,
		setProperty: async (key, value) => { settings.set(key, value); },
		resetProperty: async key => { settings.delete(key); },
		prefetch: async () => {},
		connect: () => 1, disconnect: () => {},
	};
	const bus = busFixture();
	const messages = [];
	const released = [];
	let resolveIcon;
	const worker = await createWorker({
		id: 'notifyd',
		send: (type, payload) => messages.push({ type, payload }),
		services: {
			xfconf: { channel: () => channel }, bus,
			display: { monitors: () => monitors, activeMonitor: () => 'second', subscribe: () => () => {} },
			garcon: { listApplications: async () => [] },
			fs: { openUrl: () => new Promise(resolve => { resolveIcon = resolve; }), releaseUrl: id => released.push(id) },
			icons: { lookup: async () => undefined },
		},
	});
	const { handlers } = bus.objects.get('/org/freedesktop/Notifications:org.freedesktop.Notifications');
	assert.deepEqual(await handlers.Notify(['Test', 0, '/tmp/image.png', 'Summary', 'Body', ['default', 'Open'], [], 0]), [1]);
	assert.equal(messages.filter(m => m.type === 'bubble').length, 2);
	worker.receive({ type: 'measure', payload: { id: 1, monitorId: 'second', version: 1, width: 200, height: 100 } });
	assert.deepEqual(messages.at(-1), { type: 'position', payload: { id: 1, monitorId: 'second', x: 1384, y: 56, width: 200, height: 100 } });
	assert.deepEqual(await handlers.Notify(['Test', 1, '', 'Replacement', '', ['default', 'Open'], [], 0]), [1]);
	worker.receive({ type: 'dismiss', payload: { id: 1, version: 1 } });
	assert.deepEqual(bus.signals, []);
	resolveIcon({ url: 'blob:stale', releaseId: 'stale' });
	await new Promise(resolve => setImmediate(resolve));
	assert.deepEqual(released, ['stale']);
	worker.receive({ type: 'action', payload: { id: 1, version: 2, action: 'default' } });
	assert.deepEqual(bus.signals.map(signal => signal.slice(2)), [
		['ActionInvoked', 'us', [1, 'default']], ['NotificationClosed', 'uu', [1, 2]],
	]);
	worker.dispose();
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(bus.names.size, 0);
	assert.equal(bus.objects.size, 0);
});

import { childVisibility } from './xfce-notify-window.ts';

test('notification child visibility follows icon-only and gauge settings', () => {
	const base = { summary: 'Summary', body: 'Body', iconOnly: false, iconUrl: 'blob:icon', actions: [{ id: 'a' }], gaugeValueSet: false, showTextWithGauge: false };
	assert.deepEqual(childVisibility(base), { summary: true, body: true, icon: true, content: true, gauge: false, actions: true });
	assert.deepEqual(childVisibility({ ...base, gaugeValueSet: true }), { summary: false, body: false, icon: true, content: true, gauge: true, actions: false });
	assert.deepEqual(childVisibility({ ...base, gaugeValueSet: true, showTextWithGauge: true }), { summary: true, body: true, icon: true, content: true, gauge: true, actions: false });
	assert.deepEqual(childVisibility({ ...base, iconOnly: true }), { summary: false, body: false, icon: true, content: false, gauge: false, actions: true });
});

test('turning off both effects during fade still expires the notification', () => {
	const f = fixture(true, false);
	f.window.setExpireTimeout(2000);
	f.window.realize();
	f.clock.tick(1250);
	f.window.doFadeout = false;
	f.clock.tick(50);
	assert.deepEqual(f.closed, [CloseReason.Expired]);
});

import { isNotificationLink } from './xfce-notify-common.ts';
test('links accept only the supported absolute URI protocols', () => {
	for (const url of ['https://example.test/', 'http://example.test/', 'mailto:a@example.test', 'ftp://example.test/file']) assert.equal(isNotificationLink(url), true);
	for (const url of ['javascript:alert(1)', 'data:text/html,hi', '/relative', 'file:///etc/passwd']) assert.equal(isNotificationLink(url), false);
});

test('independent monitor hover timers close all copies when any expires', async () => {
	const f = await daemonFixture([], { monitorIds: () => ['left', 'right'] });
	const { id } = await f.daemon.notify(request({ expireTimeout: 2000 }));
	assert.equal(f.clock.jobs.size, 2);
	f.daemon.pointerMotion(id, 'left');
	assert.equal(f.clock.jobs.size, 1);
	f.clock.tick(2000);
	assert.deepEqual(f.events.at(-1), ['closed', id, CloseReason.Expired]);
	assert.equal(f.clock.jobs.size, 0);
	f.daemon.dispose();
});

import { slideDirection } from './xfce-notify-window.ts';
test('slide moves to the physical edge before drawing the clipped content', () => {
	const clock = new FakeClock();
	const pixels = [];
	const closed = [];
	const window = new XfceNotifyWindow({
		opacity: () => {}, slide: p => pixels.push(p), closed: r => closed.push(r), actionInvoked: () => {},
	}, 0.9, false, true, clock, () => 20, () => 16);
	window.setExpireTimeout(2000);
	window.realize();
	clock.tick(1200 + 25);
	assert.deepEqual(pixels, [10]);
	clock.tick(25);
	assert.deepEqual(pixels, [10, 17]);
	clock.tick(25);
	assert.deepEqual(pixels, [10, 17, 27]);
	clock.tick(25);
	assert.deepEqual(closed, [CloseReason.Expired]);
	assert.equal(slideDirection(4, false), -1);
	assert.equal(slideDirection(4, true), 1);
});

import { resolveNotificationSound } from './notifyd-sound.ts';
test('sound hints play once per notification and respect suppress-sound, mute, and DND', async () => {
	const sounds = [];
	const f = await daemonFixture([], { sound: true, monitorIds: () => ['left', 'right'], events: { sound: (id, sound) => sounds.push([id, sound]) } });
	const { id } = await f.daemon.notify(request({ hints: { 'sound-name': 'message-new', 'sound-file': '/tmp/test.wav' } }));
	assert.deepEqual(sounds, [[id, { file: '/tmp/test.wav', name: 'message-new' }]]);
	await f.daemon.notify(request({ replacesId: id, hints: { 'sound-name': 'new' } }));
	assert.deepEqual(sounds.at(-1), [id, { name: 'new' }]);
	await f.daemon.notify(request({ hints: { 'suppress-sound': true, 'sound-name': 'new' } }));
	f.change('/mute-sounds', true);
	await f.daemon.notify(request({ hints: { 'sound-name': 'new' } }));
	f.change('/mute-sounds', false);
	f.change('/do-not-disturb', true);
	await f.daemon.notify(request({ hints: { 'sound-name': 'new' } }));
	assert.equal(sounds.length, 2);
	assert.ok(f.daemon.getCapabilities().includes('sound'));
	f.daemon.dispose();
});

test('default capabilities match the wasm build without sound, and sound hints are ignored', async () => {
	const sounds = [];
	const f = await daemonFixture([], { events: { sound: (id, sound) => sounds.push([id, sound]) } });
	assert.deepEqual(f.daemon.getCapabilities(), [
		'action-icons', 'actions', 'body', 'body-hyperlinks', 'body-markup', 'icon-static', 'x-canonical-private-icon-only',
	]);
	await f.daemon.notify(request({ hints: { 'sound-name': 'message-new', 'sound-file': '/tmp/test.wav' } }));
	assert.deepEqual(sounds, []);
	f.daemon.dispose();
	const w = await workerFixture([monitorA]);
	assert.deepEqual(await w.bus.objects.get('/org/freedesktop/Notifications:org.freedesktop.Notifications').handlers.GetCapabilities([]), [[
		'action-icons', 'actions', 'body', 'body-hyperlinks', 'body-markup', 'icon-static', 'x-canonical-private-icon-only',
	]]);
	await w.worker.dispose();
});

test('sound theme resolves guest inherited files and respects disabled marker', async () => {
	const files = new Map([
		['/usr/share/sounds/Custom/index.theme', '[Sound Theme]\nInherits=freedesktop\nDirectories=stereo\n[stereo]\nOutputProfile=stereo'],
		['/usr/share/sounds/freedesktop/stereo/message.oga', 'sound'],
		['/tmp/test.wav', 'sound'],
	]);
	const fs = {
		stat: async path => { if (!files.has(path)) throw Error('not found'); return { directory: false }; },
		readFile: async path => { if (!files.has(path)) throw Error('not found'); return new TextEncoder().encode(files.get(path)); },
	};
	const env = { HOME: '/home/user', XDG_DATA_DIRS: '/usr/share' };
	assert.equal(await resolveNotificationSound(fs, env, { name: 'message-new' }, 'Custom'), '/usr/share/sounds/freedesktop/stereo/message.oga');
	assert.equal(await resolveNotificationSound(fs, env, { file: '/tmp/test.wav' }, 'Custom'), '/tmp/test.wav');
	assert.equal(await resolveNotificationSound(fs, env, { name: '../secret' }, 'Custom'), undefined);
	files.set('/usr/share/sounds/Custom/stereo/message-new.disabled', '');
	assert.equal(await resolveNotificationSound(fs, env, { name: 'message-new' }, 'Custom'), undefined);
});

import { NotifydTheme } from './notifyd-theme.ts';
test('theme reload publishes only latest completed provider and preserves it on failure', async () => {
	const pending = new Map();
	const published = [];
	const errors = [];
	const theme = new NotifydTheme({
		loadComponent(name, path, scope) {
			assert.equal(path, 'xfce-notify-4.0/gtk.css');
			assert.equal(scope, 'xfce-notifyd-bubble');
			return new Promise((resolve, reject) => pending.set(name, { resolve, reject }));
		},
	}, (...args) => published.push(args), error => errors.push(error));
	const old = theme.change('Default');
	const latest = theme.change('Smoke');
	pending.get('Smoke').resolve('smoke CSS');
	await theme.ready();
	pending.get('Default').resolve('old CSS');
	await Promise.all([old, latest]);
	assert.deepEqual(published, [['Smoke', 'smoke CSS']]);
	const missing = theme.change('Missing');
	pending.get('Missing').reject(Error('missing'));
	await missing;
	assert.equal(errors.length, 1);
	assert.equal(published.length, 1);
	const disposed = theme.change('Bright');
	theme.dispose();
	pending.get('Bright').resolve('bright CSS');
	await disposed;
	assert.equal(published.length, 1);
});

test('a failed theme change still renames the theme for new popups only', async () => {
	const published = [];
	const renamed = [];
	const theme = new NotifydTheme({
		loadComponent: async (name) => { if (name === 'Missing') throw Error('missing'); return name + ' CSS'; },
	}, (...args) => published.push(args), () => {}, name => renamed.push(name));
	await theme.change('Smoke');
	await theme.change('Missing');
	await theme.change('bad/name');
	assert.deepEqual(published, [['Smoke', 'Smoke CSS']]);
	assert.deepEqual(renamed, ['Missing', 'bad/name']);
});

test('out of range timeout, urgency and gauge values keep the GParamSpec previous value', async () => {
	const f = await daemonFixture([['/do-not-disturb', false]]);
	const a = await f.daemon.notify(request({ expireTimeout: -5 }));
	assert.equal(f.events.find((e) => e[0] === 'show' && e[1] === a.id)[2].expireTimeout, 0);
	f.clock.tick(100000);
	assert.equal(f.events.some((e) => e[0] === 'closed' && e[1] === a.id), false);
	const b = await f.daemon.notify(request({ expireTimeout: 3000, hints: { value: { signature: 'i', value: 42 } } }));
	await f.daemon.notify(request({ replacesId: b.id, expireTimeout: -7, hints: { value: { signature: 'i', value: 150 } } }));
	const update = f.events.findLast((e) => e[0] === 'update' && e[1] === b.id)[2];
	assert.equal(update.expireTimeout, 3000);
	assert.equal(update.gaugeValue, 42);
	const c = await f.daemon.notify(request({ hints: { value: { signature: 'i', value: -1 }, urgency: { signature: 'y', value: 7 } } }));
	const shown = f.events.find((e) => e[0] === 'show' && e[1] === c.id)[2];
	assert.equal(shown.gaugeValue, 0);
	assert.equal(shown.urgency, Urgency.Low);
	const d = await f.daemon.notify(request({ hints: { urgency: { signature: 'y', value: 2 } } }));
	await f.daemon.notify(request({ replacesId: d.id, hints: { urgency: { signature: 'y', value: 9 } } }));
	assert.equal(f.events.findLast((e) => e[0] === 'update' && e[1] === d.id)[2].urgency, Urgency.Critical);
	f.daemon.dispose();
	const g = await daemonFixture([['/expire-timeout', -1]]);
	const e = await g.daemon.notify(request());
	assert.equal(g.events.find((x) => x[0] === 'show' && x[1] === e.id)[2].expireTimeout, 0);
	g.daemon.dispose();
});

test('an invalid urgency byte is not critical for DND suppression', async () => {
	const f = await daemonFixture([['/do-not-disturb', true]]);
	assert.equal((await f.daemon.notify(request({ hints: { urgency: { signature: 'y', value: 7 } } }))).suppressed, true);
	f.daemon.dispose();
});

test('hints are read in message order with upstream variant type checks', async () => {
	const f = await daemonFixture();
	const shown = async (overrides) => {
		const { id } = await f.daemon.notify(request(overrides));
		return f.events.find((e) => e[0] === 'show' && e[1] === id)[2];
	};
	let p = await shown({ hints: [['urgency', { signature: 'y', value: 2 }], ['urgency', { signature: 's', value: 'x' }]] });
	assert.equal(p.urgency, Urgency.Critical);
	p = await shown({ appIcon: 'app-icon', hints: [['image-data', { signature: 's', value: 'not pixels' }]] });
	assert.equal(p.iconName, null);
	assert.equal(p.iconPixmap, null);
	p = await shown({ appIcon: 'app-icon', hints: [['image-path', { signature: 'o', value: '/org/icon' }]] });
	assert.equal(p.iconName, '/org/icon');
	p = await shown({ appIcon: 'app-icon', hints: [['image-path', { signature: 's', value: '/a.png' }], ['image_path', { signature: 'i', value: 1 }]] });
	assert.equal(p.iconName, 'app-icon');
	p = await shown({ actions: ['go', 'Go'], hints: [['action-icons', { signature: 'b', value: true }], ['action-icons', { signature: 's', value: 'no' }]] });
	assert.equal(p.actions.idsAreIconNames, true);
	f.daemon.dispose();
});

import { asciiStrcasecmp, matchString } from './xfce-notify-daemon.ts';
test('muted and known application matching follow GLib folding and byte order', async () => {
	assert.equal(matchString('strasse', 'Straße App'), true);
	assert.equal(matchString('ﬁre', 'Firefox'), true);
	assert.equal(matchString('', 'anything'), true);
	assert.equal(matchString('fox', 'Firefox'), false);
	assert.ok(asciiStrcasecmp('\u{1F600}', '�') > 0);
	assert.ok(asciiStrcasecmp('abc', 'ABD') < 0);
	const f = await daemonFixture([
		['/applications/known_applications', ['� app']],
		['/applications/muted_applications', ['Straße']],
	]);
	assert.equal((await f.daemon.notify(request({ appName: 'STRASSE' }))).suppressed, true);
	await f.daemon.notify(request({ appName: '\u{1F600}' }));
	assert.deepEqual(f.settings.get('/applications/known_applications'), ['STRASSE', '� app', '\u{1F600}']);
	f.daemon.dispose();
});

test('turning DND on closes nonurgent notifications in ascending ID order', async () => {
	const f = await daemonFixture();
	await f.daemon.notify(request({ replacesId: 50 }));
	await f.daemon.notify(request());
	f.change('/do-not-disturb', true);
	assert.deepEqual(f.events.filter((e) => e[0] === 'closed').map((e) => e[1]), [1, 50]);
	f.daemon.dispose();
});

test('a window moved off a removed monitor keeps its running timer', async () => {
	const opacity = [];
	const f = await daemonFixture([], { monitorIds: () => ['gone'], events: { opacity: (id, value, monitorId) => opacity.push(monitorId) } });
	const { id } = await f.daemon.notify(request({ expireTimeout: 2000 }));
	f.clock.tick(1000);
	f.daemon.moveWindow(id, 'gone', 'first');
	f.daemon.pointerMotion(id, 'first');
	assert.equal(opacity.at(-1), 'first');
	f.daemon.pointerLeave(id, 'first');
	f.clock.tick(2000);
	assert.deepEqual(f.events.at(-1), ['closed', id, CloseReason.Expired]);
	f.daemon.dispose();
});

import { nextIconOnlyState, iconOnlyWidthRequest, iconImageProperties, actionTooltip, gaugeWidthRequest } from './xfce-notify-window.ts';
test('icon-only layout applies only when toggled on an update with a visible icon', () => {
	const data = (version, iconOnly, iconUrl = 'blob:icon', iconResolved = true) => ({ version, iconOnly, iconUrl, iconResolved });
	let state = nextIconOnlyState(undefined, data(1, true, null, false));
	assert.equal(state, undefined);
	state = nextIconOnlyState(state, data(1, true));
	assert.deepEqual(state, { version: 1, flag: true, layout: false, widthRequest: -1 });
	state = nextIconOnlyState(state, data(2, false));
	assert.deepEqual(state, { version: 2, flag: false, layout: false, widthRequest: -1 });
	assert.equal(nextIconOnlyState(state, data(3, true, null, false)), state);
	state = nextIconOnlyState(state, data(3, true));
	assert.deepEqual(state, { version: 3, flag: true, layout: true, widthRequest: 192 });
	assert.deepEqual(nextIconOnlyState({ version: 1, flag: false, layout: false, widthRequest: -1 }, data(2, true, null)), { version: 2, flag: true, layout: false, widthRequest: -1 });
	const base = { summary: 'S', body: 'B', iconOnly: true, iconUrl: 'blob:icon', actions: [], gaugeValueSet: true, showTextWithGauge: false };
	assert.deepEqual(childVisibility(base, false), { summary: false, body: false, icon: true, content: true, gauge: true, actions: false });
});

test('pixbuf icons only shrink, action tooltips only on icon buttons, gauge has no width request', () => {
	assert.deepEqual(iconImageProperties(true, 2), { 'pixel-size': -1, 'icon-surface': { scale: 2, limit: 96 } });
	assert.deepEqual(iconImageProperties(false, 2), { 'pixel-size': 48, 'icon-surface': undefined });
	assert.equal(actionTooltip({ label: 'Open', iconUrl: null }), null);
	assert.equal(actionTooltip({ label: 'Open', iconUrl: 'blob:open' }), 'Open');
	assert.equal(actionTooltip({ label: '', iconUrl: 'blob:default' }), 'Default Action');
	assert.equal(gaugeWidthRequest, -1);
});

import { themedIconNames } from './notifyd.worker.ts';
test('themed icon names use GThemedIcon default fallbacks then image-missing', () => {
	assert.deepEqual(themedIconNames('dialog-information'), ['dialog-information', 'dialog', 'dialog-information-symbolic', 'dialog-symbolic', 'image-missing']);
	assert.deepEqual(themedIconNames('mail-new-symbolic'), ['mail-new-symbolic', 'mail-symbolic', 'mail-new', 'mail', 'image-missing']);
});

async function workerFixture(monitors, initial = [], icons = {}) {
	const settings = new Map(initial);
	const channel = {
		hasProperty: async key => settings.has(key),
		getProperty: async (key, fallback) => settings.get(key) ?? fallback,
		setProperty: async (key, value) => { settings.set(key, value); },
		resetProperty: async key => { settings.delete(key); },
		prefetch: async () => {},
		connect: () => 1, disconnect: () => {},
	};
	const bus = busFixture();
	const messages = [];
	let listener;
	const display = { list: monitors };
	const worker = await createWorker({
		id: 'notifyd',
		send: (type, payload) => messages.push({ type, payload }),
		services: {
			xfconf: { channel: () => channel }, bus,
			display: { monitors: () => display.list, activeMonitor: () => display.list[0]?.id, subscribe: callback => { listener = callback; return () => {}; } },
			garcon: { listApplications: async () => [] },
			fs: { openUrl: async path => ({ url: 'file:' + path, releaseId: path }), releaseUrl: () => {} },
			icons: { lookup: async name => icons[name] ? { url: icons[name] } : undefined },
		},
	});
	const { handlers } = bus.objects.get('/org/freedesktop/Notifications:org.freedesktop.Notifications');
	return {
		worker, messages, bus,
		notify: (appIcon = '', hints = [], replaces = 0) => handlers.Notify(['Test', replaces, appIcon, 'Summary', 'Body', [], hints, 0]),
		setMonitors: list => { display.list = list; listener(list); },
		settle: () => new Promise(resolve => setTimeout(resolve, 50)),
	};
}

const monitorA = { id: 'a', x: 0, y: 0, width: 800, height: 600, workarea: { x: 0, y: 40, width: 800, height: 560 }, scale: 1, primary: true };
const monitorB = { ...monitorA, id: 'b', x: 800, primary: false, workarea: { ...monitorA.workarea, x: 800 } };

test('a screen change places every popup again in descending ID order', async () => {
	const f = await workerFixture([monitorA]);
	for (let i = 0; i < 3; ++i) await f.notify();
	for (const id of [1, 2, 3]) f.worker.receive({ type: 'measure', payload: { id, monitorId: 'a', version: 1, width: 200, height: 100 } });
	const y = () => Object.fromEntries(f.messages.filter(m => m.type === 'position').slice(-3).map(m => [m.payload.id, m.payload.y]));
	assert.deepEqual(y(), { 1: 56, 2: 172, 3: 288 });
	f.setMonitors([monitorA]);
	assert.deepEqual(f.messages.filter(m => m.type === 'position').slice(-3).map(m => m.payload.id), [3, 2, 1]);
	assert.deepEqual(y(), { 3: 56, 2: 172, 1: 288 });
	await f.worker.dispose();
});

test('a new monitor gets no popup for a shown notification, a removed one moves it to monitor 0', async () => {
	const f = await workerFixture([monitorA], [['/show-notifications-on', 'all-monitors']]);
	await f.notify();
	f.setMonitors([monitorA, monitorB]);
	assert.equal(f.messages.some(m => m.type === 'bubble' && m.payload.monitorId === 'b'), false);
	f.setMonitors([monitorB]);
	assert.ok(f.messages.some(m => m.type === 'remove' && m.payload.monitorId === 'a'));
	assert.ok(f.messages.some(m => m.type === 'bubble' && m.payload.monitorId === 'b'));
	await f.worker.dispose();
});

test('worker resolves themed fallbacks, image-missing and pixbuf icons', async () => {
	const f = await workerFixture([monitorA], [], { 'dialog': 'icon:dialog', 'image-missing': 'icon:missing' });
	const last = id => f.messages.filter(m => m.type === 'bubble' && m.payload.id === id).at(-1).payload;
	const [a] = await f.notify('dialog-information');
	const [b] = await f.notify('no-such-icon');
	const [c] = await f.notify('/tmp/none.png');
	const [d] = await f.notify('', [['image-data', { signature: '(iiibiiay)', value: [1, 1, 3, false, 8, 3, [1, 2, 3]] }]]);
	assert.equal(f.messages.find(m => m.type === 'bubble' && m.payload.id === a).payload.iconResolved, false);
	await f.settle();
	assert.equal(last(a).iconUrl, 'icon:dialog');
	assert.equal(last(a).iconResolved, true);
	assert.equal(last(b).iconUrl, 'icon:missing');
	assert.equal(last(c).iconUrl, 'file:/tmp/none.png');
	assert.equal(last(d).iconPixbuf, true);
	assert.deepEqual(last(d).iconPixmapSize, { width: 1, height: 1 });
	assert.match(last(d).iconUrl, /^data:image\/png;base64,/);
	await f.worker.dispose();
});

test('icon-only width uses the scaled pixbuf clip and is latched until toggled off', () => {
	assert.equal(iconOnlyWidthRequest(undefined, 2), 192);
	assert.equal(iconOnlyWidthRequest({ width: 13, height: 7 }, 1), 52);
	assert.equal(iconOnlyWidthRequest({ width: 13, height: 7 }, 2), 28);
	assert.equal(iconOnlyWidthRequest({ width: 48, height: 100 }, 2), 92);
	assert.equal(iconOnlyWidthRequest({ width: 80, height: 20 }, 1), 192);
	const data = { version: 1, iconOnly: false, iconUrl: 'blob:icon', iconResolved: true, iconPixmapSize: { width: 13, height: 7 } };
	let state = nextIconOnlyState(undefined, data, 2);
	state = nextIconOnlyState(state, { ...data, version: 2, iconOnly: true }, 2);
	assert.equal(state.widthRequest, 28);
	state = nextIconOnlyState(state, { ...data, version: 3, iconOnly: true, iconPixmapSize: { width: 80, height: 20 } }, 2);
	assert.equal(state.widthRequest, 28);
	state = nextIconOnlyState(state, { ...data, version: 4 }, 2);
	assert.equal(state.widthRequest, -1);
});

test('unresolved replacement keeps prior icon URL and pixbuf metadata together', async () => {
	const f = await workerFixture([monitorA], [], { dialog: 'icon:dialog' });
	const last = id => f.messages.filter(m => m.type === 'bubble' && m.payload.id === id).at(-1).payload;
	const [id] = await f.notify('', [['image-data', { signature: '(iiibiiay)', value: [1, 1, 3, false, 8, 3, [1, 2, 3]] }]]);
	await f.settle();
	const original = last(id);
	await f.notify('dialog', [], id);
	const unresolved = f.messages.find(m => m.type === 'bubble' && m.payload.id === id && m.payload.version === 2 && !m.payload.iconResolved).payload;
	assert.equal(unresolved.iconUrl, original.iconUrl);
	assert.equal(unresolved.iconPixbuf, true);
	assert.deepEqual(unresolved.iconPixmapSize, { width: 1, height: 1 });
	await f.settle();
	assert.equal(last(id).iconUrl, 'icon:dialog');
	assert.equal(last(id).iconPixbuf, false);
	assert.equal(last(id).iconPixmapSize, undefined);
	await f.worker.dispose();
});

test('typed xfconf settings: a value of another GType means the default, as upstream', async () => {
	// xfconf_channel_get_uint and the property-changed GValue take a value
	// only of the setting's own type: an int /min-width is the 150 default
	const settings = new Map([
		['/min-width-enabled', { signature: 'b', value: true }],
		['/min-width', { signature: 'i', value: 420 }],
		['/expire-timeout', { signature: 'u', value: 3 }],
		['/notify-location', { signature: 's', value: 'bottom-right' }],
	]);
	let changed;
	const channel = {
		hasProperty: async key => settings.has(key),
		getProperty: async (key, fallback) => settings.get(key)?.value ?? fallback,
		getPropertyVariant: async key => settings.get(key),
		setProperty: async (key, value, signature) => { settings.set(key, { signature, value }); },
		resetProperty: async key => { settings.delete(key); },
		prefetch: async () => {},
		connect: (signal, callback) => { assert.equal(signal, 'property-changed-variant'); changed = callback; return 1; },
		disconnect: () => { changed = undefined; },
	};
	const noop = () => {};
	const daemon = new XfceNotifyDaemon({ settings: channel, clock: new FakeClock(), events: { show: noop, update: noop, remove: noop, opacity: noop, slide: noop, closed: noop, actionInvoked: noop, theme: noop } });
	await daemon.loadConfig();
	assert.equal(daemon.config.minWidthEnabled, true);
	assert.equal(daemon.config.minWidth, 150);
	assert.equal(daemon.config.expireTimeout, 10000);
	assert.equal(daemon.config.notifyLocation, 3);
	const change = (path, signature, value) => { const v = { signature, value }; settings.set(path, v); changed(channel, path, v); };
	change('/min-width', 'u', 420);
	assert.equal(daemon.config.minWidth, 420);
	change('/min-width', 'i', 500);
	assert.equal(daemon.config.minWidth, 150);
	change('/expire-timeout', 'i', 2);
	assert.equal(daemon.config.expireTimeout, 2000);
	change('/initial-opacity', 'i', 1);
	assert.equal(daemon.config.initialOpacity, 0.9);
	change('/do-not-disturb', 'i', 1);
	assert.equal(daemon.config.doNotDisturb, false);
	change('/notify-location', 'u', 1);
	assert.equal(daemon.config.notifyLocation, 2);
	changed(channel, '/min-width', undefined);
	assert.equal(daemon.config.minWidth, 150);
	daemon.dispose();
});

test('typed migrations: only a uint is an old enum value or log size', async () => {
	const settings = new Map([
		['/notify-location', { signature: 'u', value: 1 }],
		['/log-level', { signature: 'i', value: 1 }],
		['/log-max-size', { signature: 'i', value: 0 }],
	]);
	await migrateSettings({
		hasProperty: async key => settings.has(key),
		getProperty: async (key, fallback) => settings.get(key)?.value ?? fallback,
		getPropertyVariant: async key => settings.get(key),
		setProperty: async (key, value, signature) => { settings.set(key, { signature, value }); },
		resetProperty: async key => { settings.delete(key); },
		prefetch: async () => {},
		connect: () => 1,
		disconnect: () => {},
	});
	assert.deepEqual(settings.get('/notify-location'), { signature: 's', value: 'bottom-left' });
	assert.deepEqual(settings.get('/log-level'), { signature: 'i', value: 1 });
	// an int 0 is not read: get_uint gives the default 1000, so logging stays on
	assert.deepEqual(settings.get('/log-max-size-enabled'), { signature: 'b', value: true });
	assert.deepEqual(settings.get('/log-max-size'), { signature: 'i', value: 0 });
});
