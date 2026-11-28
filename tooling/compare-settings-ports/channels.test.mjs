import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseChannelDump, diffChannels, diffChannelMaps } from './channels.mjs';

test('parseChannelDump reads scalars with their value', () => {
	const props = parseChannelDump('/general/theme            Default\n/general/title_alignment  left\n');
	assert.deepEqual(props['/general/theme'], ['Default']);
	assert.deepEqual(props['/general/title_alignment'], ['left']);
});

test('parseChannelDump keeps a value that looks like a path', () => {
	const props = parseChannelDump('/backdrop/last-image   /usr/share/backgrounds/xfce/xfce-verticals.png\n');
	assert.deepEqual(props['/backdrop/last-image'], ['/usr/share/backgrounds/xfce/xfce-verticals.png']);
});

test('parseChannelDump collects array elements and drops the size header', () => {
	const text = [
		'/general/workspace_names',
		'Value is an array with 3 items:',
		'',
		'One',
		'Two',
		'Three',
		'',
	].join('\n');
	const props = parseChannelDump(text);
	assert.deepEqual(props['/general/workspace_names'], ['One', 'Two', 'Three']);
});

test('parseChannelDump tolerates empty and blank input', () => {
	// parseChannelDump returns a null-prototype map; compare by key count.
	assert.equal(Object.keys(parseChannelDump('')).length, 0);
	assert.equal(Object.keys(parseChannelDump('\n\n')).length, 0);
	assert.equal(Object.keys(parseChannelDump(undefined)).length, 0);
});

test('diffChannels reports added, changed and removed, sorted by path', () => {
	const before = { '/a': ['1'], '/b': ['x'], '/z': ['keep'] };
	const after = { '/a': ['2'], '/z': ['keep'], '/c': ['new'] };
	const diff = diffChannels(before, after);
	assert.deepEqual(diff.added, [{ path: '/c', value: ['new'] }]);
	assert.deepEqual(diff.changed, [{ path: '/a', from: ['1'], to: ['2'] }]);
	assert.deepEqual(diff.removed, [{ path: '/b', value: ['x'] }]);
});

test('diffChannels treats equal array values as unchanged', () => {
	const diff = diffChannels({ '/n': ['One', 'Two'] }, { '/n': ['One', 'Two'] });
	assert.deepEqual(diff, { added: [], changed: [], removed: [] });
});

test('diffChannelMaps diffs parsed dumps per channel and carries exit codes', () => {
	const before = { xfwm4: { code: 0, stdout: '/general/theme  Default\n', stderr: '' } };
	const after = { xfwm4: { code: 0, stdout: '/general/theme  Dark\n', stderr: '' } };
	const out = diffChannelMaps(before, after);
	assert.equal(out.xfwm4.codeBefore, 0);
	assert.equal(out.xfwm4.codeAfter, 0);
	assert.deepEqual(out.xfwm4.diff.changed, [{ path: '/general/theme', from: ['Default'], to: ['Dark'] }]);
});
