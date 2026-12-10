// libxfce4ui 4.21.9, xfce4-about/main.c, GPL-2.0-or-later.
// Copyright (C) 2019 Xfce Development Team.
// Worker holds icon lookup and help/URI launching; GTK widgets in main.view.ts.
// Skipped: HAVE_GLIBTOP and VENDOR_INFO branches (disabled in wasm build),
// GOptionContext GTK initialization (handled by host), GMainLoop (host lifecycle).
import type { WorkerContext, WorkerProgram, ProgramMessage } from '../../vgtk/shell';
import { aboutDialog } from './xfce4-about-dialog.ts';

export const xfceAboutInfo = [
	['xfwm4', 'org.xfce.xfwm4', 'Window Manager', 'Handles the placement of windows on the screen.'],
	['xfce4-panel', 'org.xfce.panel', 'Panel', 'Provides a home for window buttons, launchers, app menu and more.'],
	['xfdesktop', 'org.xfce.xfdesktop', 'Desktop Manager', 'Sets desktop backgrounds, handles icons and more.'],
	['thunar', 'org.xfce.thunar', 'File Manager', 'Manages your files in a modern, easy-to-use and fast way.'],
	['thunar-volman', 'org.xfce.volman', 'Volume Manager', 'Manages removable drives and media for Thunar.'],
	['xfce4-session', 'org.xfce.session', 'Session Manager', 'Saves and restores your session, handles startup, autostart and shutdown.'],
	['xfce4-settings', 'org.xfce.settings.manager', 'Settings Manager', 'Configures appearance, display, keyboard and mouse settings.'],
	['xfce4-appfinder', 'org.xfce.appfinder', 'Application Finder', 'Quickly finds and launches applications installed on your system.'],
	['xfconf', 'org.xfce.settings.editor', 'Settings Daemon', 'Stores your settings in a D-Bus-based configuration system.'],
	['garcon', 'org.xfce.garcon', 'A Menu Library', 'Implements a freedesktop.org compliant menu based on GLib and GIO.'],
	['tumbler', 'org.xfce.tumbler', 'Thumbnails Service', 'Implements the thumbnail management D-Bus specification.'],
] as const;
export const docsUrl = 'https://docs.xfce.org/xfce/';
export const docsUrlSlug = '/start';

// libxfce4util 4.21.0 xfce-rc-simple.c, enough of XfceRcSimple for the
// help.rc that xfce-dialogs.c reads and writes. Parsing leaves the current
// group at the last [group] header read, and read and write both use it.
interface RcEntry { key: string; value: string; locales: [string, string][] }
interface RcGroup { name: string | null; entries: RcEntry[] }
export interface RcFile { groups: RcGroup[]; current: RcGroup }
const isSpace = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n' || c === '\v' || c === '\f' || c === '\r';
function rcUnescape(value: string): string {
	let out = '';
	for (let i = 0; i < value.length; i++) {
		if (value[i] !== '\\' || i + 1 >= value.length) { out += value[i]; continue; }
		const next = value[++i];
		out += next === ' ' ? ' ' : next === 'n' ? '\n' : next === 't' ? '\t' : next === 'r' ? '\r' : next === '\\' ? '\\' : '\\' + next;
	}
	return out;
}
function rcEscape(value: string): string {
	let out = '', i = 0;
	for (; value[i] === ' '; i++) out += '\\ ';
	for (; i < value.length; i++) {
		const c = value[i];
		if (c === ' ') out += /^[ \t\n\v\f\r]*$/.test(value.slice(i + 1)) ? '\\ ' : ' ';
		else out += c === '\n' ? '\\n' : c === '\t' ? '\\t' : c === '\r' ? '\\r' : c === '\\' ? '\\\\' : c;
	}
	return out;
}
export function parseRc(text: string): RcFile {
	const nullGroup: RcGroup = { name: null, entries: [] };
	const rc: RcFile = { groups: [nullGroup], current: nullGroup };
	for (const raw of text.split(/(?<=\n)/)) {
		let p = 0;
		while (isSpace(raw[p])) p++;
		if (p >= raw.length || raw[p] === '#') continue;
		if (raw[p] === '[') {
			const close = raw.lastIndexOf(']');
			if (close <= p) continue;
			const name = raw.slice(p + 1, close);
			rc.current = rc.groups.find(g => g.name === name) ?? (rc.groups.push({ name, entries: [] }), rc.groups.at(-1)!);
			continue;
		}
		const equal = raw.indexOf('=', p + 1);
		if (equal < 0) continue;
		let q = equal - 1;
		while (q > p && isSpace(raw[q])) q--;
		if (q === p) continue;
		let key = raw.slice(p, q + 1), locale: string | undefined;
		if (raw[q] === ']') {
			const open = raw.lastIndexOf('[', q - 1);
			if (open <= p) continue;
			key = raw.slice(p, open);
			locale = raw.slice(open + 1, q);
			if (!key || !locale) continue;
		}
		let r = equal + 1;
		while (isSpace(raw[r])) r++;
		let end = raw.length;
		while (end > r && ((isSpace(raw[end - 1]) && raw[end - 2] !== '\\') || raw[end - 1] === '\r')) end--;
		const value = rcUnescape(raw.slice(r, end));
		const entry = rc.current.entries.find(e => e.key === key);
		if (locale === undefined) {
			if (entry) entry.value = value;
			else rc.current.entries.push({ key, value, locales: [] });
		} else if (entry) {
			const known = entry.locales.find(l => l[0] === locale);
			if (known) known[1] = value;
			else entry.locales.push([locale, value]);
		}
	}
	return rc;
}
export function serializeRc(rc: RcFile): string {
	let out = '';
	for (const group of rc.groups) {
		if (!group.entries.length) continue;
		if (group.name !== null) out += '[' + group.name + ']\n';
		for (const entry of group.entries) {
			out += entry.key + '=' + rcEscape(entry.value) + '\n';
			for (const [locale, value] of entry.locales) out += entry.key + '[' + locale + ']=' + rcEscape(value) + '\n';
		}
		out += '\n';
	}
	return out;
}
// xfce_rc_read_bool_entry over the current group.
export function readRcBool(text: string, key: string): boolean | undefined {
	const value = parseRc(text).current.entries.find(e => e.key === key)?.value;
	return value === undefined ? undefined : ['true', 'on', 'yes'].includes(value.toLowerCase());
}
// xfce_rc_write_bool_entry and the flush at xfce_rc_close.
export function writeRcBool(text: string, key: string, value: boolean): string {
	const rc = parseRc(text);
	const entry = rc.current.entries.find(e => e.key === key);
	if (entry) entry.value = value ? 'true' : 'false';
	else rc.current.entries.push({ key, value: value ? 'true' : 'false', locales: [] });
	return serializeRc(rc);
}

// The owning process's streams. A kernel CLI invocation has its own
// stdout and stderr; with no process (unit tests) messages go to the console.
export interface AboutProcess {
	stdout(bytes: Uint8Array): void;
	stderr(bytes: Uint8Array): void;
	// g_log with --g-fatal-warnings aborts the process (wasm exit 134).
	abort?(): void;
	prgname: string;
	pid?: number;
	// g_log_writer_supports_color: stderr is a terminal.
	color: boolean;
	fatalWarnings: boolean;
}
const consoleProcess: AboutProcess = { stdout: () => {}, stderr: bytes => console.warn(new TextDecoder().decode(bytes).trim()), prgname: 'xfce4-about', color: false, fatalWarnings: false };

const logTime = (now: Date) => {
	const pad = (n: number, width = 2) => String(n).padStart(width, '0');
	return pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds()) + '.' + pad(now.getMilliseconds(), 3);
};
// gmessages.c g_log_writer_format_fields for a G_LOG_LEVEL_WARNING record.
export function gtkWarning(process: AboutProcess, message: string, now = new Date()): string {
	const prefix = '\n(' + process.prgname + (process.pid ? ':' + process.pid : '') + '): ';
	return process.color
		? prefix + 'Gtk-\x1b[1;33mWARNING\x1b[0m **: \x1b[34m' + logTime(now) + '\x1b[0m: ' + message + '\n'
		: prefix + 'Gtk-WARNING **: ' + logTime(now) + ': ' + message + '\n';
}
// The same writer for a G_LOG_LEVEL_MESSAGE record of DOMAIN.
export function gMessageLine(process: AboutProcess, domain: string, message: string, now = new Date()): string {
	return process.color
		? domain + '-\x1b[1;32mMessage\x1b[0m: \x1b[34m' + logTime(now) + '\x1b[0m: ' + message + '\n'
		: domain + '-Message: ' + logTime(now) + ': ' + message + '\n';
}

export async function createWorker(context: WorkerContext, process: AboutProcess = consoleProcess): Promise<WorkerProgram> {
	const { icons, fs, env, launcher, display } = context.services;
	const configHome = env.XDG_CONFIG_HOME || env.HOME + '/.config';
	const helpPath = configHome + '/xfce4/help.rc';
	// xfce-dialogs.c: setlocale (LC_MESSAGES) without its encoding, unescaped.
	const helpUri = 'https://docs.xfce.org/help.php?version=4.21&locale=' + (env.LC_ALL || env.LC_MESSAGES || env.LANG || 'C').split('.')[0];
	const readText = async (path: string) => {
		try { return new TextDecoder().decode(await fs.readFile(path)); }
		catch { return undefined; }
	};
	// XFCE_RESOURCE_CONFIG read-only opens the user file over XDG_CONFIG_DIRS.
	const readAuto = async () => {
		const dirs = [configHome, ...(env.XDG_CONFIG_DIRS || '/etc/xdg').split(':').filter(Boolean)];
		for (const dir of dirs) {
			const text = await readText(dir + '/xfce4/help.rc');
			const value = text === undefined ? undefined : readRcBool(text, 'auto-online');
			if (value !== undefined) return value;
		}
		return false;
	};
	const writeAuto = async (active: boolean) => {
		await fs.mkdir(helpPath.slice(0, helpPath.lastIndexOf('/')), true);
		await fs.writeFileAtomic(helpPath, new TextEncoder().encode(writeRcBool(await readText(helpPath) ?? '', 'auto-online', active)));
	};
	const encoder = new TextEncoder();
	const warn = (text: string) => process.stderr(encoder.encode(text));
	// xfce_dialog_show_help_uri: g_find_program_in_path ("xfce-open") and
	// "%s --launch WebBrowser '%s'" through xfce_spawn_command_line, which on
	// this non-X11 display logs that startup notification is unsupported and
	// runs the command as a child sharing this process's stdout and stderr.
	const openHelp = async () => {
		for (const dir of (env.PATH || '/usr/bin:/bin').split(':')) {
			const path = (dir || '.') + '/xfce-open';
			try { await fs.stat(path); }
			catch { continue; }
			warn(gMessageLine(process, 'libxfce4ui', 'startup notification not supported for wayland sessions'));
			const child = await launcher.spawnCapture([path, '--launch', 'WebBrowser', helpUri]);
			if (child.stdout.length) process.stdout(child.stdout);
			if (child.stderr.length) process.stderr(child.stderr);
			return;
		}
		await launcher.openUri(helpUri);
	};
	let disposed = false;
	let generation = 0;
	const refresh = async () => {
		const current = ++generation;
		const names: [string, number][] = [
			['xfce4-logo', 128], ['help-browser', 16], ['window-close-symbolic', 16], ['dialog-question', 48],
			...xfceAboutInfo.map((info): [string, number] => [info[1], 32]),
		];
		const monitor = display.monitors().find(m => m.id === display.activeMonitor()) ?? display.monitors()[0];
		const scale = Math.max(1, Math.ceil(monitor?.scale ?? 1));
		const entries = await Promise.all(names.map(async ([name, size]) => {
			try {
				const found = await icons.lookup(name, size, scale, { gicon: true });
				if (found?.url) return [name, found.url];
				if (name === 'xfce4-logo') {
					for (const [altName, altSize] of [['xfce4-logo', 48], ['distributor-logo', size], ['start-here', size]] as const) {
						const alt = await icons.lookup(altName, altSize, scale, { gicon: true });
						if (alt?.url) return [name, alt.url];
					}
				}
				return [name, ''];
			}
			catch { return [name, '']; }
		}));
		if (!disposed && current === generation) context.send('icons', Object.fromEntries(entries));
	};
	const unsubscribeDisplay = display.subscribe(() => { void refresh(); });
	const unsubscribe = icons.subscribe(() => { void refresh(); });
	return {
		async receive(message: ProgramMessage) {
			if (message.type === 'ready') await refresh();
			if (message.type === 'help') {
				if (await readAuto()) await openHelp();
				else context.send('help-confirm');
			}
			if (message.type === 'help-auto' && typeof message.payload === 'boolean') await writeAuto(message.payload);
			if (message.type === 'help-response') {
				if (message.payload === true) await openHelp();
				else await writeAuto(false);
			}
			// gtklabel.c gtk_label_activate_link: gtk_show_uri_on_window has no
			// GIO handler in this build and fails with G_IO_ERROR_NOT_SUPPORTED,
			// so the wasm program logs a warning and opens nothing. Keep that.
			if (message.type === 'open-uri' && typeof message.payload === 'string') {
				warn(gtkWarning(process, 'Unable to show \'' + message.payload + '\': Operation not supported'));
				if (process.fatalWarnings) process.abort?.();
			}
		},
		dispose() { disposed = true; unsubscribe(); unsubscribeDisplay(); },
	};
}

export const aboutWindow = { title: aboutDialog.title, width: aboutDialog.width, height: aboutDialog.height };
