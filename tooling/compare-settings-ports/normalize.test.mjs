import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalize, collectPids } from './normalize.mjs';

test('collectPids gathers only pid-marked integers', () => {
	const pids = collectPids({ launchPid: 42, exit: { code: 0 }, window: { width: 640, pid: 99 }, spawnEvents: [{ pid: 7, ppid: 42, name: 'x' }] });
	assert.deepEqual([...pids].sort((a, b) => a - b), [7, 42, 99]);
});

test('normalize masks a GLib timestamp and records it', () => {
	const { value, applied } = normalize({ stderr: 'xfce4-settings-manager-Message: 13:24:05.123: Dialog not found.' });
	assert.match(value.stderr, /HH:MM:SS\.mmm/);
	assert.ok(applied.includes('timestamp'));
});

test('normalize masks window ids', () => {
	const { value, applied } = normalize({ windowId: 'vo-window-37', text: 'owner vo-window-37' });
	assert.equal(value.windowId, 'vo-window-<n>');
	assert.equal(value.text, 'owner vo-window-<n>');
	assert.ok(applied.includes('windowId'));
});

test('normalize masks a pid in a string and in a numeric field, not an unrelated number', () => {
	const { value, applied } = normalize({
		launchPid: 1234,
		window: { width: 640 },
		stderr: '(xfce4-settings-manager:1234): warning',
	});
	assert.equal(value.launchPid, '<pid>');
	assert.equal(value.window.width, 640);
	assert.equal(value.stderr, '(xfce4-settings-manager:<pid>): warning');
	assert.ok(applied.includes('pid'));
});

test('normalize leaves a non-pid payload untouched', () => {
	const input = { op: 'cli', cases: [{ name: 'version', code: 0, stdout: 'xfwm4 4.20.0\n', stderr: '' }] };
	const { value, applied } = normalize(input);
	assert.deepEqual(value, input);
	assert.deepEqual(applied, []);
});

test('normalize accepts a shared applied set across two calls', () => {
	const applied = new Set();
	normalize({ stderr: '00:00:01.000' }, { applied });
	normalize({ launchPid: 5 }, { applied });
	assert.ok(applied.has('timestamp'));
	assert.ok(applied.has('pid'));
});
