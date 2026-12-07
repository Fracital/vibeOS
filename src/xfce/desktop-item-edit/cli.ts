// libxfce4ui 4.21.9, xfce-desktop-item-edit/main.c and xfce-die-utils.c,
// LGPL-2.0-or-later. Copyright (c) 2006 Benedikt Meurer <benny@xfce.org>.
// Option parsing, .desktop key-file parsing/serialization and filename rules.

export type DesktopItemType = 'Application' | 'Link' | 'Directory';

export const CREATE_TITLES: Record<DesktopItemType, string> = {
	Application: 'Create Launcher',
	Link: 'Create Link',
	Directory: 'Create Directory',
};

export const EDIT_TITLES: Record<DesktopItemType, string> = {
	Application: 'Edit Launcher',
	Link: 'Edit Link',
	Directory: 'Edit Directory',
};

export const MODE_ICON_NAMES: Record<DesktopItemType, string> = {
	Application: 'applications-other',
	Link: 'applications-internet',
	Directory: 'folder',
};

export interface DesktopItemEditOptions {
	createNew: boolean;
	type?: DesktopItemType;
	name?: string;
	comment?: string;
	command?: string;
	url?: string;
	icon?: string;
	xid?: string;
	printSavedUri: boolean;
	target?: string;
	prgname: string;
}

export type DesktopItemEditPlan =
	| { kind: 'exit'; code: number; stdout: string; stderr: string }
	| { kind: 'gui'; options: DesktopItemEditOptions };

export interface DesktopItemData {
	type: DesktopItemType;
	name: string;
	comment: string;
	command: string;
	url: string;
	workingDirectory: string;
	icon: string;
	startupNotify: boolean;
	terminal: boolean;
}

function versionText(prgname: string): string {
	return prgname + ' 4.21.9 (Xfce 4.21)\n\n'
		+ 'Copyright (c) 2005-2007\n'
		+ '\tos-cillation e.K. All rights reserved.\n\n'
		+ 'Copyright (c) 2008-2026\n'
		+ '\tThe Xfce development team. All rights reserved.\n\n'
		+ 'Written by Benedikt Meurer <benny@xfce.org>.\n\n'
		+ prgname + ' comes with ABSOLUTELY NO WARRANTY,\n'
		+ 'You may redistribute copies of ' + prgname + ' under the terms of\n'
		+ 'the GNU Lesser General Public License which can be found in the\n'
		+ 'libxfce4ui source package.\n\n'
		+ 'Please report bugs to <https://gitlab.xfce.org/xfce/libxfce4ui/-/issues>.\n';
}

function helpText(prgname: string): string {
	return 'Usage:\n  ' + prgname + ' [OPTION...] [FILE|FOLDER]\n\n'
		+ 'Help Options:\n'
		+ '  -h, --help               Show help options\n'
		+ '  --help-all               Show all help options\n'
		+ '  --help-gtk               Show GTK+ Options\n\n'
		+ 'Application Options:\n'
		+ '  -c, --create-new         Create a new desktop file in the given directory\n'
		+ '  -t, --type=TYPE          Type of desktop file to create (Application or Link)\n'
		+ '  --name=NAME              Preset name when creating a desktop file\n'
		+ '  --comment=COMMENT        Preset comment when creating a desktop file\n'
		+ '  --command=COMMAND        Preset command when creating a launcher\n'
		+ '  --url=URL                Preset URL when creating a link\n'
		+ '  --icon=ICON              Preset icon when creating a desktop file\n'
		+ '  --print-saved-uri        Print the final saved URI after creating or editing the file\n'
		+ '  -V, --version            Print version information and exit\n'
		+ '  --display=DISPLAY        X display to use\n\n';
}

export function normalizeDesktopType(value: string): DesktopItemType | undefined {
	if (value === 'Application') return 'Application';
	if (value === 'Link') return 'Link';
	if (value === 'Directory') return 'Directory';
	const lower = value.toLowerCase();
	if (lower === 'application') return 'Application';
	if (lower === 'link') return 'Link';
	if (lower === 'directory') return 'Directory';
	return undefined;
}

class OptionError extends Error {}

export function parseArgs(argv: readonly string[]): DesktopItemEditPlan {
	const raw0 = argv[0] ?? 'xfce-desktop-item-edit';
	const prgname = raw0.slice(raw0.lastIndexOf('/') + 1) || 'xfce-desktop-item-edit';
	const options: DesktopItemEditOptions = {
		createNew: false,
		printSavedUri: false,
		prgname,
	};
	let stopOptions = false;
	const positionals: string[] = [];
	const valueOptions = new Set([
		'type', 'name', 'comment', 'command', 'url', 'icon', 'xid',
		'display', 'class', 'gdk-debug', 'gdk-no-debug', 'gtk-module', 'gtk-debug', 'gtk-no-debug',
	]);

	const applyValue = (name: string, value: string) => {
		switch (name) {
		case 'type': {
			const parsed = normalizeDesktopType(value);
			if (!parsed) throw new OptionError('Unsupported desktop file type "' + value + '"');
			options.type = parsed;
			break;
		}
		case 'name': options.name = value; break;
		case 'comment': options.comment = value; break;
		case 'command': options.command = value; break;
		case 'url': options.url = value; break;
		case 'icon': options.icon = value; break;
		case 'xid': options.xid = value; break;
		default: break;
		}
	};

	try {
		for (let i = 1; i < argv.length; i++) {
			const arg = argv[i];
			if (stopOptions || !arg.startsWith('-') || arg === '-') {
				positionals.push(arg);
				continue;
			}
			if (arg === '--') {
				stopOptions = true;
				continue;
			}
			if (arg.startsWith('--')) {
				const eq = arg.indexOf('=');
				const name = eq < 0 ? arg.slice(2) : arg.slice(2, eq);
				const inlineValue = eq < 0 ? undefined : arg.slice(eq + 1);
				if (name === 'help' || name === 'help-all' || name === 'help-gtk') {
					return { kind: 'exit', code: 0, stdout: helpText(prgname), stderr: '' };
				}
				if (name === 'version') {
					return { kind: 'exit', code: 0, stdout: versionText(prgname), stderr: '' };
				}
				if (name === 'create-new') {
					options.createNew = true;
					continue;
				}
				if (name === 'print-saved-uri') {
					options.printSavedUri = true;
					continue;
				}
				if (name === 'g-fatal-warnings') {
					continue;
				}
				if (valueOptions.has(name)) {
					if (inlineValue !== undefined) {
						applyValue(name, inlineValue);
					} else if (i + 1 < argv.length) {
						applyValue(name, argv[++i]);
					} else {
						throw new OptionError('Missing argument for --' + name);
					}
					continue;
				}
				throw new OptionError('Unknown option ' + arg);
			}

			for (let j = 1; j < arg.length; j++) {
				const ch = arg[j];
				if (ch === 'h' || ch === '?') {
					return { kind: 'exit', code: 0, stdout: helpText(prgname), stderr: '' };
				}
				if (ch === 'V') {
					return { kind: 'exit', code: 0, stdout: versionText(prgname), stderr: '' };
				}
				if (ch === 'c') {
					options.createNew = true;
					continue;
				}
				if (ch === 't') {
					const rest = arg.slice(j + 1);
					if (rest.length > 0) {
						applyValue('type', rest);
					} else if (i + 1 < argv.length) {
						applyValue('type', argv[++i]);
					} else {
						throw new OptionError('Missing argument for -t');
					}
					break;
				}
				throw new OptionError('Unknown option -' + ch);
			}
		}
	} catch (error) {
		if (!(error instanceof OptionError)) throw error;
		return {
			kind: 'exit',
			code: 1,
			stdout: '',
			stderr: prgname + ': ' + error.message + '\n',
		};
	}

	if (positionals.length !== 1) {
		return {
			kind: 'exit',
			code: 1,
			stdout: '',
			stderr: prgname + ': No file/folder specified\n',
		};
	}

	options.target = positionals[0];
	return { kind: 'gui', options };
}

export function normalizePath(path: string): string {
	const parts: string[] = [];
	for (const seg of path.split('/')) {
		if (!seg || seg === '.') continue;
		if (seg === '..') parts.pop();
		else parts.push(seg);
	}
	return '/' + parts.join('/');
}

export function uriToPath(input: string, cwd: string): string {
	let raw = input;
	if (raw.startsWith('file://')) {
		raw = raw.slice('file://'.length);
		if (raw.startsWith('localhost/')) raw = raw.slice('localhost'.length);
		try {
			raw = decodeURIComponent(raw);
		} catch {
			// Keep undecoded string if percent-encoding is malformed
		}
	}
	if (!raw.startsWith('/')) {
		const base = cwd.endsWith('/') ? cwd : cwd + '/';
		raw = base + raw;
	}
	return normalizePath(raw);
}

export function pathToUri(path: string): string {
	const normalized = normalizePath(path);
	const encoded = normalized.split('/').map(seg => encodeURIComponent(seg)).join('/');
	return 'file://' + encoded;
}

// xfce-die-utils.c xfce_die_g_key_file_save: replace '/' and '.' with '_'.
export function sanitizeDesktopBaseName(name: string): string {
	const trimmed = name.trim();
	if (!trimmed) return 'launcher';
	const sanitized = trimmed.replace(/[/.\\\0]/g, '_');
	return sanitized || 'launcher';
}

export function desktopSuffix(type: DesktopItemType): string {
	return type === 'Directory' ? '.directory' : '.desktop';
}

function unescapeDesktopString(value: string): string {
	let out = '';
	for (let i = 0; i < value.length; i++) {
		if (value[i] !== '\\' || i + 1 >= value.length) {
			out += value[i];
			continue;
		}
		const next = value[++i];
		if (next === 's') out += ' ';
		else if (next === 'n') out += '\n';
		else if (next === 't') out += '\t';
		else if (next === 'r') out += '\r';
		else if (next === '\\') out += '\\';
		else out += '\\' + next;
	}
	return out;
}

function escapeDesktopString(value: string): string {
	let out = '';
	for (let i = 0; i < value.length; i++) {
		const c = value[i];
		if (c === '\\') out += '\\\\';
		else if (c === '\n') out += '\\n';
		else if (c === '\t') out += '\\t';
		else if (c === '\r') out += '\\r';
		else if (c === ' ' && i === 0) out += '\\s';
		else out += c;
	}
	return out;
}

export interface ParsedDesktopFile {
	hasType: boolean;
	rawType?: string;
	data: DesktopItemData;
}

export function parseDesktopFile(text: string): ParsedDesktopFile {
	const data: DesktopItemData = {
		type: 'Application',
		name: '',
		comment: '',
		command: '',
		url: '',
		workingDirectory: '',
		icon: '',
		startupNotify: false,
		terminal: false,
	};
	let hasType = false;
	let rawType: string | undefined;
	let inDesktopEntry = false;
	for (const rawLine of text.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith('#')) continue;
		if (line.startsWith('[') && line.endsWith(']')) {
			inDesktopEntry = line === '[Desktop Entry]';
			continue;
		}
		if (!inDesktopEntry) continue;
		const eq = line.indexOf('=');
		if (eq <= 0) continue;
		const key = line.slice(0, eq).trim();
		const rawVal = line.slice(eq + 1).trim();
		switch (key) {
		case 'Type': {
			hasType = true;
			rawType = unescapeDesktopString(rawVal);
			const parsed = normalizeDesktopType(rawType);
			if (parsed) data.type = parsed;
			break;
		}
		case 'Name': data.name = unescapeDesktopString(rawVal); break;
		case 'Comment': data.comment = unescapeDesktopString(rawVal); break;
		// main.c line 403: g_key_file_get_value ignores escape sequences for Exec
		case 'Exec': data.command = rawVal; break;
		case 'URL': data.url = unescapeDesktopString(rawVal); break;
		case 'Path': data.workingDirectory = unescapeDesktopString(rawVal); break;
		case 'Icon': data.icon = unescapeDesktopString(rawVal); break;
		case 'StartupNotify': data.startupNotify = rawVal.toLowerCase() === 'true'; break;
		case 'Terminal': data.terminal = rawVal.toLowerCase() === 'true'; break;
		default: break;
		}
	}
	return { hasType, rawType, data };
}

export function isComplete(data: DesktopItemData): boolean {
	if (data.type === 'Application') return data.name.length > 0 && data.command.length > 0;
	if (data.type === 'Link') return data.name.length > 0 && data.url.length > 0;
	return data.name.length > 0;
}

export function serializeDesktopFile(data: DesktopItemData, originalText?: string): string {
	// Key order matches main.c lines 244-272 and 484-531.
	const entries: [string, string, boolean][] = [
		['Version', '1.0', false],
		['Type', data.type, false],
		['Name', data.name, true],
		['Comment', data.comment, true],
	];
	if (data.type === 'Application') {
		// main.c line 499: g_key_file_set_value writes Exec without escaping
		entries.push(['Exec', data.command, false]);
		entries.push(['Icon', data.icon, true]);
		entries.push(['Path', data.workingDirectory, true]);
		entries.push(['Terminal', data.terminal ? 'true' : 'false', false]);
		entries.push(['StartupNotify', data.startupNotify ? 'true' : 'false', false]);
	} else if (data.type === 'Link') {
		entries.push(['Icon', data.icon, true]);
		entries.push(['URL', data.url, true]);
	} else {
		entries.push(['Icon', data.icon, true]);
	}

	const formatLine = (key: string, value: string, escape: boolean) =>
		key + '=' + (escape ? escapeDesktopString(value) : value);

	if (!originalText || !originalText.includes('[Desktop Entry]')) {
		const lines = ['[Desktop Entry]'];
		for (const [key, value, escape] of entries) {
			lines.push(formatLine(key, value, escape));
		}
		return lines.join('\n') + '\n';
	}

	const updateMap = new Map<string, { value: string; escape: boolean }>();
	for (const [key, value, escape] of entries) {
		updateMap.set(key, { value, escape });
	}

	const inputLines = originalText.replace(/\r\n/g, '\n').split('\n');
	if (inputLines.length > 0 && inputLines[inputLines.length - 1] === '') inputLines.pop();

	const out: string[] = [];
	const written = new Set<string>();
	let inDesktopEntry = false;
	let flushed = false;

	const flushRemaining = () => {
		if (flushed) return;
		flushed = true;
		for (const [key, value, escape] of entries) {
			if (written.has(key)) continue;
			out.push(formatLine(key, value, escape));
			written.add(key);
		}
	};

	for (const line of inputLines) {
		const trimmed = line.trim();
		if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
			if (inDesktopEntry) flushRemaining();
			inDesktopEntry = trimmed === '[Desktop Entry]';
			out.push(line);
			continue;
		}
		if (inDesktopEntry && trimmed && !trimmed.startsWith('#')) {
			const eq = trimmed.indexOf('=');
			if (eq > 0) {
				const key = trimmed.slice(0, eq).trim();
				const update = updateMap.get(key);
				if (update) {
					if (!written.has(key)) {
						out.push(formatLine(key, update.value, update.escape));
						written.add(key);
					}
					continue;
				}
			}
		}
		out.push(line);
	}
	if (inDesktopEntry) flushRemaining();

	return out.join('\n') + '\n';
}
