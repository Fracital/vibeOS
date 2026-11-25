// The native xsettings channel in the HTML desktop. On the full build the
// Appearance dialog is upstream xfce4-appearance-settings, which writes the
// xsettings channel of the session's xfconfd; every GTK program follows it
// through xfsettingsd-gtk-settings-sync (docs/VIBEOS_SESSION.md, "Live
// settings"). The HTML windows follow the same channel here: one
// xfconf-query process in the session monitors it, the role xfsettingsd has
// on X11, and each change is written to the HTML xsettings channel
// (src/dom/xfconf.ts), which src/dom/gtkTheme.ts and the HTML window
// manager already apply. Only changes travel: the HTML channel keeps its own
// stored values until the native one changes, so a full build does not
// restyle the HTML windows at its first start.
import type { VibeosSessionApi } from './nativeSession';
import { xfconf, xfconfDefaults } from './xfconf';
import type { XfconfPath } from './xfconf';

type XsettingsPath = XfconfPath<'xsettings'>;

// the properties both channels mean in the same way. The HTML cursor themes
// (kittydog, tango) and /Mouse/Speed are not GTK settings, and xfconf's
// cursor size 0 ("default") has no HTML equivalent.
const bridged: ReadonlySet<string> = new Set<XsettingsPath>([
	'/Net/ThemeName',
	'/Net/IconThemeName',
	'/Gtk/FontName',
	'/Gtk/MonospaceFontName',
	'/Xft/Antialias',
	'/Xft/Hinting',
	'/Xft/HintStyle',
	'/Xft/RGBA',
	'/Xft/DPI',
	'/Xfce/LastCustomDPI',
	'/Xfce/SyncThemes',
	'/Gtk/ButtonImages',
	'/Gtk/MenuImages',
	'/Gtk/CanChangeAccels',
	'/Gtk/DialogsUseHeader',
	'/Net/EnableEventSounds',
	'/Net/EnableInputFeedbackSounds',
	'/Gdk/WindowScalingFactor',
]);
const restartLimit = 3;
const restartMs = 1000;

// xfconf-query prints a value as _xfconf_string_from_gvalue () writes it:
// strings as they are, booleans as true or false, numbers in decimal
const parse = (path: XsettingsPath, text: string): string | number | boolean | null => {
	const sample: unknown = xfconfDefaults.xsettings[path];
	if (typeof sample === 'boolean') return text === 'true' ? true : text === 'false' ? false : null;
	if (typeof sample === 'number') {
		const number = Number(text);
		return text.trim() !== '' && Number.isFinite(number) ? number : null;
	}
	return text;
};

const apply = (path: string, text: string): void => {
	if (!bridged.has(path)) return;
	const key = path as XsettingsPath;
	const value = parse(key, text);
	if (value == null) return;
	try {
		xfconf.setProperty('xsettings', key, value as never);
	} catch {
		// a value the HTML channel has no equivalent for (an out of range DPI)
	}
};

const reset = (path: string): void => {
	if (!bridged.has(path)) return;
	try {
		xfconf.resetProperty('xsettings', path as XsettingsPath);
	} catch {
		// the HTML channel has no such property
	}
};

// starts the monitor in SESSION; returns the function that stops it
export const watchNativeXsettings = (session: VibeosSessionApi): (() => void) => {
	let stopped = false;
	let pid = 0;
	let restarts = 0;
	let timer = 0;
	// a reset property takes its system default again, or has none
	const query = (path: string): void => {
		session.xfconfQuery(['-c', 'xsettings', '-p', path]).then(
			(result) => {
				if (stopped) return;
				if (result.code === 0) apply(path, result.stdout);
				else reset(path);
			},
			(error) => console.warn('vibeOS: could not read the native ' + path, error)
		);
	};
	const start = (): void => {
		try {
			pid = session.spawn(['xfconf-query', '-c', 'xsettings', '-m', '-v'], {
				nativeOnly: true,
				onOutput: (fd, line) => {
					if (fd !== 1) return;
					const set = /^set: (\/\S+) \((.*)\)$/.exec(line);
					if (set) {
						apply(set[1], set[2]);
						return;
					}
					const unset = /^reset: (\/\S+)$/.exec(line);
					if (unset) query(unset[1]);
				},
			}).pid;
		} catch (error) {
			console.warn('vibeOS: the native xsettings monitor could not start', error);
		}
	};
	const removeExit = session.onExit((exit) => {
		if (stopped || exit.pid !== pid) return;
		pid = 0;
		if (restarts++ < restartLimit) timer = window.setTimeout(start, restartMs);
	});
	start();
	return () => {
		stopped = true;
		window.clearTimeout(timer);
		removeExit();
		if (pid) {
			try {
				session.kill(pid, 'SIGTERM');
			} catch {
				// the session is already gone
			}
		}
	};
};
