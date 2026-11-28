import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROGRAMS, ALL_PROGRAMS, CHANNELS, CONFIG_FILES, cliCases, resolveProgram } from './programs.mjs';

test('resolveProgram returns the record and rejects an unknown name', () => {
	assert.equal(resolveProgram('xfwm4-settings').portId, 'xfwm4-settings');
	assert.throws(() => resolveProgram('nope'), /Unknown program/);
});

test('the five programs map to the three port ids', () => {
	assert.deepEqual(ALL_PROGRAMS.sort(), [
		'xfce4-settings-manager', 'xfdesktop-settings', 'xfwm4-settings', 'xfwm4-tweaks-settings', 'xfwm4-workspace-settings',
	]);
	assert.equal(PROGRAMS['xfce4-settings-manager'].portId, 'settings');
	assert.equal(PROGRAMS['xfwm4-tweaks-settings'].portId, 'xfwm4-settings');
	assert.equal(PROGRAMS['xfwm4-workspace-settings'].portId, 'xfwm4-settings');
	assert.equal(PROGRAMS['xfdesktop-settings'].portId, 'xfdesktop-settings');
});

test('cliCases is the seven shared cases and uses the program version flag', () => {
	const cases = cliCases(PROGRAMS['xfwm4-tweaks-settings']);
	assert.equal(cases.length, 7);
	assert.deepEqual(cases.map((c) => c.name), ['version', 'help', 'help-all', 'help-gtk', 'unknown-option', 'missing-argument', 'positional']);
	// xfwm4-tweaks-settings uses lowercase -v (tweaks-settings.c:510).
	assert.deepEqual(cases[0].args, ['-v']);
	// every other program uses -V.
	assert.deepEqual(cliCases(PROGRAMS['xfwm4-settings'])[0].args, ['-V']);
});

test('every program runs cli and launch-close; only the manager runs settings-manager', () => {
	for (const name of ALL_PROGRAMS) {
		assert.ok(PROGRAMS[name].scenarios.includes('cli'), name + ' has cli');
		assert.ok(PROGRAMS[name].scenarios.includes('launch-close'), name + ' has launch-close');
	}
	assert.ok(PROGRAMS['xfce4-settings-manager'].scenarios.includes('settings-manager'));
	assert.ok(!PROGRAMS['xfwm4-settings'].scenarios.includes('settings-manager'));
	assert.equal(PROGRAMS['xfce4-settings-manager'].settingsManager.childProgram, 'xfwm4-settings');
});

test('external-change programs name xfconf writes; the manager has none', () => {
	assert.deepEqual(PROGRAMS['xfce4-settings-manager'].external, []);
	assert.ok(PROGRAMS['xfwm4-settings'].external.some((c) => c.path === '/general/theme'));
	assert.ok(PROGRAMS['xfwm4-workspace-settings'].external.some((c) => c.path === '/general/workspace_names'));
	assert.ok(PROGRAMS['xfdesktop-settings'].external.some((c) => c.path.endsWith('/last-image')));
});

test('the four dumped channels and the two tracked files are stable', () => {
	assert.deepEqual(CHANNELS, ['xfce4-settings-manager', 'xfwm4', 'xfce4-keyboard-shortcuts', 'xfce4-desktop']);
	assert.ok(CONFIG_FILES.some((f) => f.endsWith('/accels.scm')));
	assert.ok(CONFIG_FILES.some((f) => f.endsWith('/help.rc')));
});
