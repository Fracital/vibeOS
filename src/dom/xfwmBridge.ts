// Keeps the xfwm4 channel of the HTML Xfconf store (src/dom/xfconf.ts, which
// the HTML window manager reads) in step with the xfwm4 channel of the native
// session's xfconfd (which xfwm4-settings, xfwm4-tweaks-settings and
// xfwm4-workspace-settings write), and copies the xfwm4 keyboard shortcuts
// from xfconfd to xfwmShortcuts.ts. On X11 both sides are one xfconfd; here
// the HTML store persists in localStorage and xfconfd in the session's home,
// so this module joins them through xfconf-query processes:
//
// - at each session start, every option whose value differs between the two
//   is written to xfconfd from the HTML store, which saw every earlier native
//   change (the system xfwm4.xml of build-xfwm4-settings-wasm.sh holds the
//   HTML defaults, so a fresh home needs no write at all);
// - one long-lived "xfconf-query -c xfwm4 -m -v" reports native changes,
//   which go into the HTML store;
// - HTML changes (the lite Window Manager page, the workspace count from the
//   panel) go to xfconfd, one xfconf-query at a time, newest value first.
//
// /general/opacity is a vibeOS option and stays in the HTML store.
import { xfconf, xfconfDefaults, type XfconfAtom, type XfwmChannel } from './xfconf';
import { onNativeSessionReady, type VibeosSessionApi } from './nativeSession';
import { setXfwmShortcuts } from './xfwmShortcuts';
import { setCommandShortcuts } from './xfceCommandShortcuts';

type XfwmPath = keyof XfwmChannel & string;
type Kind = 'bool' | 'int' | 'string' | 'strings';
const htmlOnly = new Set<string>(['/general/opacity']);
const defaults = xfconfDefaults.xfwm4 as unknown as Record<string, XfconfAtom>;
const kindOf = (path: string): Kind | null => {
	if (htmlOnly.has(path) || !Object.prototype.hasOwnProperty.call(defaults, path)) return null;
	const value = defaults[path];
	if (Array.isArray(value)) return 'strings';
	return typeof value === 'boolean' ? 'bool' : typeof value === 'number' ? 'int' : 'string';
};
const bridged = (): XfwmPath[] => Object.keys(defaults).filter((path) => kindOf(path) != null) as XfwmPath[];

const sameValue = (a: unknown, b: unknown): boolean =>
	Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((item, i) => item === b[i]) : a === b;

// _xfconf_string_from_gvalue () text to the HTML value of PATH
const fromText = (path: string, text: string): XfconfAtom | undefined => {
	switch (kindOf(path)) {
		case 'bool':
			return text === 'true' ? true : text === 'false' ? false : undefined;
		case 'int': {
			const value = Number(text);
			return Number.isInteger(value) ? value : undefined;
		}
		case 'string':
			return text;
		default:
			return undefined;
	}
};

// "xfconf-query -lv": the property name padded to the longest one plus two
// spaces, then the value (property names have no spaces)
const parseListing = (stdout: string): Map<string, string> => {
	const values = new Map<string, string>();
	for (const line of stdout.split('\n')) {
		const match = /^(\/\S+)(?: +(.*))?$/.exec(line);
		if (match) values.set(match[1], match[2] ?? '');
	}
	return values;
};

// "xfconf-query -p PATH" of a string array: "Value is an array with N
// items:", a blank line, then one item per line
const parseArray = (stdout: string): string[] | null => {
	const lines = stdout.split('\n');
	const head = /^Value is an array with (\d+) items:$/.exec(lines[0] ?? '');
	if (!head) return null;
	return lines.slice(2, 2 + Number(head[1]));
};

interface Bridge {
	session: VibeosSessionApi;
	// values written to xfconfd whose monitor line has not come back yet
	echoes: Map<string, XfconfAtom[]>;
	// the newest HTML value of each path that waits for its xfconf-query
	queue: Map<string, XfconfAtom>;
	writing: boolean;
	// the path whose native value goes into the HTML store. Only its echo is
	// skipped: what the HTML side writes in reaction (the workspace names
	// that follow a new count, src/dom/workspaces.ts) still goes to xfconfd
	applying: string | null;
	stopped: boolean;
	cleanup: Array<() => void>;
}

const writeArgs = (path: string, value: XfconfAtom): string[] => {
	const kind = kindOf(path);
	const base = ['-c', 'xfwm4', '-p', path];
	if (kind === 'strings') {
		const items = value as readonly string[];
		// xfconf-query cannot set an empty array; xfwm4-workspace-settings
		// never writes one, and a reset gives the same unset names
		if (items.length === 0) return [...base, '-r'];
		return [...base, '-n', '-a', ...items.flatMap((item) => ['--type=string', `--set=${item}`])];
	}
	// --set=VALUE: a negative integer after a separate -s would be an option
	return [...base, '-n', `--type=${kind}`, `--set=${String(value)}`];
};

const flush = async (bridge: Bridge): Promise<void> => {
	if (bridge.writing) return;
	bridge.writing = true;
	try {
		while (!bridge.stopped && bridge.queue.size) {
			const [path, value] = bridge.queue.entries().next().value as [string, XfconfAtom];
			bridge.queue.delete(path);
			const expected = bridge.echoes.get(path) ?? [];
			expected.push(value);
			bridge.echoes.set(path, expected);
			const result = await bridge.session.xfconfQuery(writeArgs(path, value));
			if (result.code !== 0) {
				console.warn(`vibeOS xfwm4 bridge: xfconf-query ${path} failed: ${result.stderr}`);
				bridge.echoes.set(path, expected.filter((item) => item !== value));
			}
		}
	} finally {
		bridge.writing = false;
	}
};

const push = (bridge: Bridge, path: string, value: XfconfAtom): void => {
	bridge.queue.delete(path);
	bridge.queue.set(path, value);
	void flush(bridge);
};

// a native value into the HTML store, unless it is the echo of a write
const applyNative = (bridge: Bridge, path: string, value: XfconfAtom | undefined): void => {
	if (value === undefined) return;
	const expected = bridge.echoes.get(path);
	if (expected?.length) {
		const at = expected.findIndex((item) => sameValue(item, value));
		if (at >= 0) {
			// older writes of the same path were superseded by this one
			expected.splice(0, at + 1);
			if (!expected.length) bridge.echoes.delete(path);
			return;
		}
	}
	// a newer HTML value waits for its write: it wins
	if (bridge.queue.has(path)) return;
	const current = xfconf.getProperty('xfwm4', path as XfwmPath);
	if (sameValue(current, value)) return;
	bridge.applying = path;
	try {
		xfconf.setProperty('xfwm4', path as XfwmPath, value as never);
	} catch (error) {
		// a value the HTML window manager cannot take (out of its range)
		console.warn(`vibeOS xfwm4 bridge: ignored native ${path} = ${String(value)}`, error);
	} finally {
		bridge.applying = null;
	}
};

const readArray = async (bridge: Bridge, path: string): Promise<string[] | null> => {
	const result = await bridge.session.xfconfQuery(['-c', 'xfwm4', '-p', path]);
	if (result.code !== 0) return [];
	return parseArray(result.stdout);
};

// "set: PATH (VALUE)" and "reset: PATH" lines of "xfconf-query -m -v"
const monitorLine = (line: string): { path: string; value: string | null } | null => {
	const set = /^set: (\/\S+) \((.*)\)$/.exec(line);
	if (set) return { path: set[1], value: set[2] };
	const bare = /^set: (\/\S+)$/.exec(line);
	if (bare) return { path: bare[1], value: '' };
	const reset = /^reset: (\/\S+)$/.exec(line);
	return reset ? { path: reset[1], value: null } : null;
};

const onMonitor = async (bridge: Bridge, line: string): Promise<void> => {
	const change = monitorLine(line);
	if (!change || bridge.stopped) return;
	const kind = kindOf(change.path);
	if (!kind) return;
	if (kind === 'strings') {
		// If this monitor event is the echo of our own write and no newer HTML
		// write is queued, consume the echo directly without spawning a
		// redundant xfconf-query process just to read back what we wrote.
		const expected = bridge.echoes.get(change.path);
		if (change.value !== null && expected?.length && !bridge.queue.has(change.path)) {
			expected.shift();
			if (!expected.length) bridge.echoes.delete(change.path);
			return;
		}
		// _xfconf_string_from_gvalue () has no text for an array: read it
		applyNative(bridge, change.path, change.value === null ? [] : ((await readArray(bridge, change.path)) ?? undefined));
		return;
	}
	if (change.value === null) {
		// a reset falls back to the system channel, which holds the HTML default
		applyNative(bridge, change.path, defaults[change.path]);
		return;
	}
	applyNative(bridge, change.path, fromText(change.path, change.value));
};

// /xfwm4/custom while /xfwm4/custom/override is true, else /xfwm4/default
// (xfce_shortcuts_provider_get_shortcuts ())
const readShortcuts = async (session: VibeosSessionApi): Promise<void> => {
	const result = await session.xfconfQuery(['-c', 'xfce4-keyboard-shortcuts', '-lv']);
	if (result.code !== 0) return;
	const listing = parseListing(result.stdout);
	const custom = listing.get('/xfwm4/custom/override') === 'true';
	const prefix = custom ? '/xfwm4/custom/' : '/xfwm4/default/';
	const map: Record<string, string> = {};
	for (const [path, action] of listing) {
		if (!path.startsWith(prefix) || path === prefix + 'override') continue;
		map[path.slice(prefix.length)] = action;
	}
	setXfwmShortcuts(map, custom);
	const commandPrefix = listing.get('/commands/custom/override') === 'true' ? '/commands/custom/' : '/commands/default/';
	const commands: Record<string,string> = {};
	for (const [path, command] of listing) {
		if (!path.startsWith(commandPrefix)) continue;
		const key = path.slice(commandPrefix.length);
		if (!key.includes('/') && key !== 'override') commands[key] = command;
	}
	setCommandShortcuts(commands);
};

const startMonitor = (bridge: Bridge, args: string[], onLine: (line: string) => void): void => {
	let pid = 0;
	const begin = (): void => {
		if (bridge.stopped) return;
		try {
			pid = bridge.session.spawn(['xfconf-query', ...args], {
				onOutput: (fd, text) => {
					if (fd !== 1) return;
					for (const line of text.split('\n')) if (line) onLine(line);
				},
			}).pid;
		} catch {
			// the session ended: the next session starts a new bridge
			stopXfwmBridge();
		}
	};
	const removeExit = bridge.session.onExit((exit) => {
		if (exit.pid !== pid || bridge.stopped) return;
		// a monitor that ended (xfconfd restarted) is started again
		console.warn(`vibeOS xfwm4 bridge: xfconf-query ${args.join(' ')} ended; restarting it`);
		window.setTimeout(begin, 1000);
	});
	bridge.cleanup.push(removeExit, () => {
		if (pid) bridge.session.kill(pid, 'TERM');
	});
	begin();
};

let running: Bridge | null = null;

const start = async (session: VibeosSessionApi): Promise<void> => {
	if (running?.session === session) return;
	stopXfwmBridge();
	const bridge: Bridge = {
		session, echoes: new Map(), queue: new Map(), writing: false, applying: null, stopped: false, cleanup: [],
	};
	running = bridge;
	// changes from now on are seen by the monitor; the listing below may
	// already show some of them, which applyNative takes as no-ops
	startMonitor(bridge, ['-c', 'xfwm4', '-m', '-v'], (line) => void onMonitor(bridge, line));
	let shortcutTimer = 0;
	startMonitor(bridge, ['-c', 'xfce4-keyboard-shortcuts', '-m'], (line) => {
		// Ignore startup banner lines ("Start monitoring channel ..."): only
		// real property changes trigger a re-read of the shortcut tree.
		if (!/^(?:set|reset): \//.test(line)) return;
		// one dialog action writes many properties (a reset of the tree):
		// read the tree once they are done
		window.clearTimeout(shortcutTimer);
		shortcutTimer = window.setTimeout(() => void readShortcuts(session), 300);
	});
	bridge.cleanup.push(() => window.clearTimeout(shortcutTimer));
	bridge.cleanup.push(
		xfconf.subscribe(
			(change) => {
				if (bridge.applying === change.path || bridge.stopped || !kindOf(change.path)) return;
				push(bridge, change.path, change.value);
			},
			{ channel: 'xfwm4' }
		)
	);
	const [listed] = await Promise.all([session.xfconfQuery(['-c', 'xfwm4', '-lv']), readShortcuts(session)]);
	if (bridge.stopped) return;
	const native = listed.code === 0 ? parseListing(listed.stdout) : new Map<string, string>();
	let writes = 0;
	for (const path of bridged()) {
		const html = xfconf.getProperty('xfwm4', path);
		let value: XfconfAtom | undefined;
		if (kindOf(path) === 'strings') value = native.has(path) ? ((await readArray(bridge, path)) ?? undefined) : [];
		else value = native.has(path) ? fromText(path, native.get(path) ?? '') : undefined;
		if (value !== undefined && sameValue(value, html)) continue;
		// a key the system channel leaves unset (the margins) reads as the
		// default in xfwm4 (settings.c), so an HTML default needs no write
		if (value === undefined && sameValue(html, defaults[path])) continue;
		push(bridge, path, html);
		writes++;
	}
	if (writes) console.info(`vibeOS xfwm4 bridge: wrote ${writes} xfwm4 options to xfconfd`);
};

export const stopXfwmBridge = (): void => {
	if (!running) return;
	running.stopped = true;
	for (const cleanup of running.cleanup.splice(0)) {
		try {
			cleanup();
		} catch {
			/* the session may be gone */
		}
	}
	running = null;
};

let installed = false;
// starts the bridge with every native session (src/dom/desktop.ts, full build)
export const installXfwmBridge = (): void => {
	if (installed) return;
	installed = true;
	onNativeSessionReady((session) => {
		start(session).catch((error: unknown) => console.warn('vibeOS xfwm4 bridge: could not start', error));
	});
};
