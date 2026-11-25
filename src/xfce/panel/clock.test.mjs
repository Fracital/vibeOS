import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ClockTime, intervalFromFormat } from './plugins/clock/clock-time.js';
import { ClockPlugin } from './plugins/clock/clock.js';
import { DigitalClock, DigitalLayout } from './plugins/clock/clock-digital.js';

test('clock time zone and shipped format presets', () => {
	const date = new Date('2026-11-25T20:56:12.345Z');
	const utc = new ClockTime('UTC', 'en-US');
	assert.equal(utc.strdupStrftime('%Y-%m-%d %R', date), '2026-11-25 20:56');
	assert.equal(utc.strdupStrftime('%-l:%M:%S %P', date), '8:56:12 pm');
	assert.equal(utc.strdupStrftime('%A %d %B %Y', date), 'Wednesday 25 November 2026');
	assert.equal(utc.strdupStrftime('Week %V', date), 'Week 48');
	assert.equal(new ClockTime('America/New_York').strdupStrftime('%R', date), '15:56');
	assert.equal(new ClockTime('not-a-zone').strdupStrftime('%R', date), '20:56');
	assert.equal(utc.strdupStrftime('%Q', date), null);
	assert.equal(intervalFromFormat('%R'), 60);
	assert.equal(intervalFromFormat('%T'), 1);
});

test('digital clock layout and worker data use upstream defaults', () => {
	const now = () => new Date('2026-11-25T20:56:12Z');
	const plugin = new ClockPlugin({timezone:'UTC'}, 'en-US', () => {}, now);
	assert.deepEqual(plugin.snapshot().labels.map(label => label.text), ['2026-11-25','20:56']);
	plugin.digital.layout = DigitalLayout.TimeDate;
	assert.deepEqual(plugin.snapshot().labels.map(label => label.text), ['20:56','2026-11-25']);
	const legacy = new ClockPlugin({timezone:'UTC','digital-format':'%T'}, 'en-US', () => {}, now);
	assert.deepEqual(legacy.snapshot().labels.map(label => label.text), ['20:56:12']);
	const fuzzy = new ClockPlugin({timezone:'UTC',mode:3}, 'en-US', () => {}, now);
	assert.equal(fuzzy.snapshot().labels[0].text,'five to nine');
	assert.throws(() => new ClockPlugin({mode:0}, 'en-US', () => {}), /not implemented/);
});
