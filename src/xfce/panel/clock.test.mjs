import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ClockTime, intervalFromFormat, guestLocalTimezone } from './plugins/clock/clock-time.js';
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
	assert.throws(() => new ClockPlugin({mode:5}, 'en-US', () => {}), /Invalid clock mode/);
});

import { analogAngles } from './plugins/clock/clock-analog.js';
import { binaryRects, BinaryMode } from './plugins/clock/clock-binary.js';
import { lcdGlyphs, lcdRatio } from './plugins/clock/clock-lcd.js';
test('graphic clock modes use upstream angles, bit geometry, LCD digit sequence',()=>{
	const time={hour:13,minute:5,second:30};
	assert.ok(Math.abs(analogAngles(time,false).hour-(Math.PI-Math.PI/6*(1+5/60)))<1e-12);
	assert.equal(analogAngles(time,false).second,0);
	assert.equal(binaryRects({hour:0,minute:1,second:0},BinaryMode.Decimal,false,false,false,21,21).length,1);
	assert.equal(lcdRatio(true,true),4.5);
	const glyphs=lcdGlyphs(time,{seconds:true,military:false,meridiem:true,flash:false,inactive:true},108,24);
	assert.deepEqual(glyphs.map(g=>g.value),[-1,1,1,0,5,1,3,0,11]);
	for(const mode of [0,1,4]){
		const clock=new ClockPlugin({mode,timezone:'UTC','show-seconds':true},'en-US',()=>{},()=>new Date('2026-11-25T13:05:30Z'));
		assert.equal(clock.snapshot().graphic.time.hour,13);
		assert.equal(clock.snapshot().graphic.seconds,true);
	}
});

test('guest clock local zone comes from guest TZ or localtime and not browser locale',async()=>{
	assert.equal(await guestLocalTimezone({},{}),'UTC');
	assert.equal(await guestLocalTimezone({TZ:'America/New_York'},{}),'America/New_York');
	assert.equal(await guestLocalTimezone({}, {readlink:async()=> '../usr/share/zoneinfo/Europe/Paris'}),'Europe/Paris');
	assert.equal(await guestLocalTimezone({TZ:'not-a-zone'},{}),'UTC');
	assert.equal(await guestLocalTimezone({}, {readlink:async()=>{throw Error('ENOENT')}}),'UTC');
});
