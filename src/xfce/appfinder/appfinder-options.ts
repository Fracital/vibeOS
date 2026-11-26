// main.c option_entries and gtk_init_with_args / GOptionContext semantics.
// GTK's display/class/module options are consumed during parsing. Their
// platform effects and CLI stdout/exit routing belong to the kernel host.
export interface AppfinderOptions {
	expanded: boolean;
	toggle: boolean;
	quit: boolean;
	daemon: boolean;
	replace: boolean;
	disableServer: boolean;
	version: boolean;
	help?: 'application' | 'all' | 'gtk';
	gtk: { display?: string; class?: string; name?: string; modules: string[]; fatalWarnings: boolean; gdkDebug?: string; gdkNoDebug?: string; gtkDebug?: string; gtkNoDebug?: string };
	remaining: string[];
}

const short = { c: 'collapsed', V: 'version', r: 'replace', q: 'quit', t: 'toggle-window' } as const;
const flags = ['collapsed', 'version', 'replace', 'quit', 'disable-server', 'toggle-window', 'daemon', 'g-fatal-warnings'];
const argumentsWithValue = ['display', 'class', 'name', 'gtk-module', 'gdk-debug', 'gdk-no-debug', 'gtk-debug', 'gtk-no-debug'];

export function parseLaunch(argv: readonly string[]): AppfinderOptions {
	const options: AppfinderOptions = {
		expanded: argv[0]?.split('/').at(-1) !== 'xfrun4',
		toggle: false, quit: false, daemon: false, replace: false, disableServer: false, version: false,
		gtk: { modules: [], fatalWarnings: false }, remaining: [],
	};
	const setFlag = (name: string) => {
		switch (name) {
			case 'collapsed': options.expanded = false; break;
			case 'toggle-window': options.toggle = true; break;
			case 'disable-server': options.disableServer = true; break;
			case 'quit': options.quit = true; break;
			case 'daemon': options.daemon = true; break;
			case 'replace': options.replace = true; break;
			case 'version': options.version = true; break;
			case 'g-fatal-warnings': options.gtk.fatalWarnings = true; break;
		}
	};
	for (let i = 1; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--') {
			// GLib keeps the separator when the remaining operands could be
			// interpreted as options. main.c ignores the remaining operands.
			const rest = argv.slice(i + 1);
			if (rest.some(value => value.startsWith('-') && value !== '-')) options.remaining.push('--');
			options.remaining.push(...rest);
			break;
		}
		if (arg.startsWith('--')) {
			const eq = arg.indexOf('=');
			const name = arg.slice(2, eq < 0 ? undefined : eq);
			if (eq < 0 && (name === 'help' || name === 'help-all' || name === 'help-gtk')) {
				options.help = name === 'help' ? 'application' : name === 'help-all' ? 'all' : 'gtk';
				break;
			}
			if (flags.includes(name)) setFlag(name);
			else if (argumentsWithValue.includes(name)) {
				const value = eq >= 0 ? arg.slice(eq + 1) : argv[++i];
				if (value === undefined) throw Error('Missing argument for --' + name);
				if (name === 'gtk-module') options.gtk.modules.push(value);
				else if (name === 'gdk-debug') options.gtk.gdkDebug = value;
				else if (name === 'gdk-no-debug') options.gtk.gdkNoDebug = value;
				else if (name === 'gtk-debug') options.gtk.gtkDebug = value;
				else if (name === 'gtk-no-debug') options.gtk.gtkNoDebug = value;
				else options.gtk[name as 'display' | 'class' | 'name'] = value;
			} else throw Error('Unknown option ' + arg);
		} else if (arg.startsWith('-') && arg.length > 1) {
			for (const letter of arg.slice(1)) {
				if (letter === 'h' || letter === '?') {
					options.help = 'application';
					return options;
				}
				const name = short[letter as keyof typeof short];
				if (!name) throw Error('Unknown option ' + arg);
				setFlag(name);
			}
		} else options.remaining.push(arg);
	}
	return options;
}
