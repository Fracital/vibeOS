// main.c: early option processing and exit paths. GOption's C locale help
// layout, with the versions and copyright year from the pinned guest build.
import { parseLaunch } from './appfinder-options';

export interface AppfinderCliOutput {
	code: number;
	stdout: string;
	stderr: string;
}

const helpOptions = [
	['-h, --help', 'Show help options'],
	['--help-all', 'Show all help options'],
	['--help-gtk', 'Show GTK+ Options'],
];
const applicationOptions = [
	['-c, --collapsed', 'Start in collapsed mode'],
	['-V, --version', 'Print version information and exit'],
	['-r, --replace', 'Replace the existing service'],
	['-q, --quit', 'Quit all instances'],
	['--disable-server', 'Do not try to use or become a D-Bus service'],
	['-t, --toggle-window', 'Toggle window visibility of background service'],
	['--daemon', 'Run in daemon mode'],
	['--display=DISPLAY', 'X display to use'],
];
const gtkOptions = [
	['--class=CLASS', 'Program class as used by the window manager'],
	['--name=NAME', 'Program name as used by the window manager'],
	['--gdk-debug=FLAGS', 'GDK debugging flags to set'],
	['--gdk-no-debug=FLAGS', 'GDK debugging flags to unset'],
	['--gtk-module=MODULES', 'Load additional GTK+ modules'],
	['--g-fatal-warnings', 'Make all warnings fatal'],
	['--gtk-debug=FLAGS', 'GTK+ debugging flags to set'],
	['--gtk-no-debug=FLAGS', 'GTK+ debugging flags to unset'],
];

function section(title: string, options: string[][]): string {
	return title + '\n' + options.map(([flag, description]) =>
		'  ' + flag.padEnd(25) + description + '\n').join('') + '\n';
}

export function renderAppfinderCli(argv: readonly string[]): AppfinderCliOutput | undefined {
	const name = argv[0]?.split('/').at(-1) || 'xfce4-appfinder';
	let options;
	try {
		options = parseLaunch(argv);
	} catch (error) {
		return { code: 1, stdout: '', stderr: 'xfce4-appfinder: ' + (error as Error).message +
			'.\nType "xfce4-appfinder --help" for usage.\n' };
	}
	if (options.help) {
		// U+2026 is emitted by GOption, not authored punctuation.
		let stdout = 'Usage:\n  ' + name + ' [OPTION\u2026]\n\n';
		if (options.help !== 'gtk') stdout += section('Help Options:', helpOptions);
		if (options.help === 'gtk' || options.help === 'all') {
			const entries = [...gtkOptions];
			if (options.help === 'gtk') entries.splice(2, 0, applicationOptions[applicationOptions.length - 1]);
			stdout += section('GTK+ Options', entries);
		}
		if (options.help !== 'gtk') stdout += section('Application Options:', applicationOptions);
		return { code: 0, stdout, stderr: '' };
	}
	if (options.version) return {
		code: 0, stderr: '',
		stdout: 'xfce4-appfinder 4.21.1 (Xfce 4.21)\n\nCopyright (c) 2004-2026\n\tThe Xfce development team. All rights reserved.\n\n' +
			'Please report bugs to <https://gitlab.xfce.org/xfce/xfce4-appfinder/-/issues>.\n',
	};
	// Quit must ask the real bus (and return its result), not print a
	// fabricated success or failure. Other options continue GUI startup.
	return undefined;
}
