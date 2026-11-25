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

async function daemonFixture(initial = []) {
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
		resetProperty: async (key) => { settings.delete(key); },
		prefetch: async () => {},
		connect: (_, callback) => { changed = callback; return 1; },
		disconnect: () => { changed = undefined; },
	};
	const daemon = new XfceNotifyDaemon({
		settings: channel, clock,
		events: {
			show: (n, config) => events.push(['show', n.id, structuredClone(n.properties), config]),
			update: (n) => events.push(['update', n.id, structuredClone(n.properties)]),
			remove: (id) => events.push(['remove', id]),
			opacity: () => {},
			slide: () => {},
			closed: (id, reason) => events.push(['closed', id, reason]),
			actionInvoked: (id, action) => events.push(['action', id, action]),
			theme: (theme) => events.push(['theme', theme]),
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

test('concurrent requests serialize known application writes', async () => {
	const f = await daemonFixture();
	const result = await Promise.all(['Z', 'A', 'M'].map((appName) => f.daemon.notify(request({ appName }))));
	assert.deepEqual(result.map((r) => r.id), [1, 2, 3]);
	assert.deepEqual(f.settings.get('/applications/known_applications'), ['A', 'M', 'Z']);
	f.daemon.dispose();
});
