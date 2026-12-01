// The five settings programs under test and what each scenario needs. Static
// data only; the main harness and the in-page driver read it. Facts come
// from the feature tables in .feature-tables/{settings,xfwm4-settings,
// xfdesktop-settings}.md and the port.ts cli descriptors.
//
// portId is the ?native-<id>=1 flag that enables the JS port; the same built
// site runs the wasm program with no flag (the reference) and the port with
// the flag (the candidate). versionFlag is -V everywhere except
// xfwm4-tweaks-settings, whose GOption table uses lowercase -v
// (tweaks-settings.c:510). channels are the four dumped before and after a
// launch. missingArgFlag is an option that requires a value, used for the
// "missing option argument" CLI case.

// The four xfconf channels dumped with `xfconf-query -c <ch> -lv`.
export const CHANNELS = ['xfce4-settings-manager', 'xfwm4', 'xfce4-keyboard-shortcuts', 'xfce4-desktop'];

// Files under ~/.config a launch may create or change (HOME is /home/user,
// XDG_CONFIG_HOME is /home/user/.config; vibeos-session.mjs:47,72).
export const CONFIG_FILES = [
	'/home/user/.config/xfce4/desktop/accels.scm',
	'/home/user/.config/xfce4/help.rc',
];

// The CLI cases of scenario 1, shared by every program. An unknown option and
// a positional argument are deliberately included: a positional argument
// starts the GUI on every program (the GOption tables leave it in argv), so
// the driver closes the window through the WM and still records the exit.
export function cliCases(program) {
	return [
		{ name: 'version', args: [program.versionFlag] },
		{ name: 'help', args: ['--help'] },
		{ name: 'help-all', args: ['--help-all'] },
		{ name: 'help-gtk', args: ['--help-gtk'] },
		{ name: 'unknown-option', args: ['--vibeos-nonexistent-option'] },
		{ name: 'missing-argument', args: [program.missingArgFlag] },
		{ name: 'positional', args: ['positional-argument'] },
	];
}

export const PROGRAMS = {
	'xfce4-settings-manager': {
		name: 'xfce4-settings-manager',
		portId: 'settings',
		versionFlag: '-V',
		// -d NAME requires a value (main.c:36,40; "Missing argument for -d.").
		missingArgFlag: '-d',
		scenarios: ['cli', 'launch-close', 'help', 'settings-manager'],
		external: [],
		// Scenario 4: single-click the Window Manager category item, which
		// spawns xfwm4-settings as a child of the manager (SM-SPAWN-08).
		settingsManager: { itemLabel: 'Window Manager', childProgram: 'xfwm4-settings' },
	},
	'xfwm4-settings': {
		name: 'xfwm4-settings',
		portId: 'xfwm4-settings',
		versionFlag: '-V',
		// -s/--socket-id requires an INT (xfwm4-settings.c:240-249).
		missingArgFlag: '-s',
		scenarios: ['cli', 'launch-close', 'external', 'help'],
		external: [
			// Style tab: theme (shipped Dark) and title alignment.
			{ channel: 'xfwm4', path: '/general/theme', set: ['-s', 'Dark'] },
			{ channel: 'xfwm4', path: '/general/title_alignment', set: ['-s', 'right'] },
		],
	},
	'xfwm4-tweaks-settings': {
		name: 'xfwm4-tweaks-settings',
		portId: 'xfwm4-settings',
		versionFlag: '-v',
		missingArgFlag: '-s',
		scenarios: ['cli', 'launch-close', 'external', 'help'],
		external: [
			// Accessibility tab: tile_on_move toggles wrap_windows (XT-ACC-06).
			{ channel: 'xfwm4', path: '/general/tile_on_move', set: ['-s', 'false'] },
		],
	},
	'xfwm4-workspace-settings': {
		name: 'xfwm4-workspace-settings',
		portId: 'xfwm4-settings',
		versionFlag: '-V',
		missingArgFlag: '-s',
		scenarios: ['cli', 'launch-close', 'external', 'help'],
		external: [
			{ channel: 'xfwm4', path: '/general/workspace_count', set: ['-s', '3'] },
			{
				channel: 'xfwm4',
				path: '/general/workspace_names',
				set: ['-n', '-a', '-t', 'string', '-s', 'One', '-t', 'string', '-s', 'Two', '-t', 'string', '-s', 'Three'],
			},
		],
	},
	'xfdesktop-settings': {
		name: 'xfdesktop-settings',
		portId: 'xfdesktop-settings',
		versionFlag: '-V',
		// --display takes a value under the GTK group; -e/--enable-debug and
		// -V take none, so --display is the missing-argument probe.
		missingArgFlag: '--display',
		scenarios: ['cli', 'launch-close', 'external', 'help'],
		external: [
			// Background tab: the backdrop last-image for the Broadway monitor
			// and workspace 0 (XS-BG per-target path; monitor connector
			// Broadway-0). Legacy and target paths both read last-image.
			{
				channel: 'xfce4-desktop',
				path: '/backdrop/screen0/monitorBroadway-0/workspace0/last-image',
				set: ['-n', '-t', 'string', '-s', '/usr/share/backgrounds/xfce/xfce-verticals.png'],
			},
		],
	},
};

export function resolveProgram(name) {
	const program = PROGRAMS[name];
	if (!program) throw new Error('Unknown program ' + name + '; known: ' + Object.keys(PROGRAMS).join(', '));
	return program;
}

export const ALL_PROGRAMS = Object.keys(PROGRAMS);
