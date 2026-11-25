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
