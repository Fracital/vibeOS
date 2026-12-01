// XfceRc config files as xfce_dialog_show_help reads and writes them:
// libxfce4util 4.21.0 libxfce4util/xfce-rc-simple.c (line parser, groups,
// localized entries, writer), xfce-rc-config.c (user file over the system
// files), xfce-rc.c (_xfce_rc_init, bool entries), xfce-resource.c (the
// XFCE_RESOURCE_CONFIG search list) and xfce-i18n.c xfce_locale_match.
// LGPL-2.0-or-later. Built with prefix /usr, so SYSCONFDIR is /etc and
// DEFAULT_XDG_CONFIG_DIRS is "/etc/xdg:/etc/xfce4:/etc/xdg".
//
// Locale: the wasm libc is musl, whose setlocale (LC_ALL, "") takes the
// first non-empty of LC_ALL, LC_<category> and LANG, else "C.UTF-8".
// Skipped: _res_init creating the XDG home directories on first use.

// What the program's worker gives this module: file access in the guest.
// readFile returns undefined for a path that is missing or not a regular
// file (g_file_test G_FILE_TEST_IS_REGULAR, or fopen failing).
export interface RcFiles {
	readFile(path: string): Promise<string | undefined>;
	writeFileAtomic(path: string, text: string): Promise<void>;
	mkdir(path: string): Promise<void>;
	// g_critical and g_message texts, for the host to format and print
	log?(level: 'critical' | 'message', domain: string, text: string): void;
}

export type RcEnv = Readonly<Record<string, string | undefined>>;

// xfce-rc-simple.c NULL_GROUP: the entries before the first [section]
const nullGroup = '[NULL]';

interface LEntry { locale: string; value: string }
interface Entry { key: string; value: string; locales: LEntry[] }
interface Group { name: string; entries: Entry[] }

// musl setlocale (LC_MESSAGES, NULL) after gtk_init's setlocale (LC_ALL, "")
export function messagesLocale(env: RcEnv): string {
	return env.LC_ALL || env.LC_MESSAGES || env.LANG || 'C.UTF-8';
}

// xfce-i18n.c xfce_locale_match: 50 for a full match; 3, 2 or 1 when
// locale2 matches locale1 up to its '@', '.' or '_'; else 0.
export function xfceLocaleMatch(locale1: string, locale2: string): number {
	let i = 0;
	while (i < locale1.length && i < locale2.length && locale1[i] === locale2[i]) i++;
	if (i === locale1.length) return i === locale2.length ? 50 : 0;
	if (i === locale2.length) return ({ '@': 3, '.': 2, '_': 1 } as Record<string, number>)[locale1[i]] ?? 0;
	return 0;
}

// g_ascii_isspace
function isSpace(c: string | undefined): boolean {
	return c === ' ' || c === '\t' || c === '\n' || c === '\v' || c === '\f' || c === '\r';
}

// strcmp on UTF-16 units, the same order for the ASCII locale names
function strcmp(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

export type RcLine = { section: string } | { key: string; value: string; locale?: string };

export class XfceRcSimple {
	readonly filename: string;
	readonly readonly: boolean;
	// xfce-rc.c _xfce_rc_init: LANGUAGE split on ':', and the LC_MESSAGES
	// locale unless it is C or POSIX
	readonly languages?: string[];
	readonly locale?: string;
	readonly groups: Group[] = [];
	group: Group;
	dirty = false;

	// xfce-rc-simple.c _xfce_rc_simple_new
	constructor(filename: string, readonly: boolean, env: RcEnv) {
		this.filename = filename;
		this.readonly = readonly;
		if (env.LANGUAGE != null) this.languages = env.LANGUAGE.split(':');
		const locale = messagesLocale(env);
		if (locale !== 'C' && locale !== 'POSIX') this.locale = locale;
		this.group = this.addGroup(nullGroup);
	}

	// xfce-rc-simple.c simple_add_group
	private addGroup(name: string): Group {
		const found = this.groups.find(group => group.name === name);
		if (found) return found;
		const group: Group = { name, entries: [] };
		this.groups.push(group);
		return group;
	}

	// xfce-rc-simple.c simple_add_entry
	private addEntry(key: string, value: string, locale?: string): Entry {
		let entry = this.group.entries.find(item => item.key === key);
		if (!entry) {
			// a localized line creates the plain entry with its own value too
			entry = { key, value, locales: [] };
			this.group.entries.push(entry);
			if (locale === undefined) return entry;
		}
		if (locale === undefined) {
			entry.value = value;
			return entry;
		}
		// the locales are kept sorted and searched from the end; one lower
		// than every existing locale still lands at the end, as in the C
		let before = -1;
		let existing: LEntry | undefined;
		for (let i = entry.locales.length - 1; i >= 0; i--) {
			const result = strcmp(entry.locales[i].locale, locale);
			if (result === 0) {
				existing = entry.locales[i];
				break;
			}
			if (result < 0) {
				before = i;
				break;
			}
		}
		if (existing) existing.value = value;
		else if (before >= 0) entry.locales.splice(before + 1, 0, { locale, value });
		else entry.locales.push({ locale, value });
		return entry;
	}

	// xfce-rc-simple.c simple_parse_line on one line as getline returns it
	// (with its '\n'); undefined for a line the parser skips
	static parseLine(line: string): RcLine | undefined {
		let p = 0;
		while (isSpace(line[p])) p++;
		if (p >= line.length || line[p] === '#') return undefined;
		if (line[p] === '[') {
			const q = line.lastIndexOf(']');
			if (q > p) return { section: line.slice(p + 1, q) };
			return undefined;
		}
		let q = line.indexOf('=', p + 1);
		if (q < 0) return undefined;
		let r = q + 1;
		for (--q; isSpace(line[q]); --q);
		// this also drops one-character keys, as the C does
		if (q === p) return undefined;
		let key: string;
		let locale: string | undefined;
		if (line[q] === ']') {
			let s = q - 1;
			for (; line[s] !== '[' && s > p; --s);
			if (line[s] !== '[') return undefined;
			key = line.slice(p, s);
			locale = line.slice(s + 1, q);
			if (key === '' || locale === '') return undefined;
		} else key = line.slice(p, q + 1);
		while (isSpace(line[r])) r++;
		let end = line.length;
		// "\ " at the end of the string is kept
		while (end > r && ((isSpace(line[end - 1]) && line[end - 2] !== '\\') || line[end - 1] === '\r')) --end;
		const raw = line.slice(r, end);
		let value = '';
		for (let i = 0; i < raw.length;) {
			if (raw[i] !== '\\') {
				value += raw[i++];
				continue;
			}
			const next = raw[i + 1];
			if (next === ' ') value += ' ';
			else if (next === 'n') value += '\n';
			else if (next === 't') value += '\t';
			else if (next === 'r') value += '\r';
			else if (next === '\\') value += '\\';
			// a trailing backslash copies the terminating NUL and ends the value
			else if (next === undefined) {
				value += '\\';
				break;
			} else value += '\\' + next;
			i += 2;
		}
		return { key, value, locale };
	}

	// xfce-rc-simple.c xfce_locale_match_rc
	private localeMatch(locale: string): number {
		if (this.languages) {
			for (const language of this.languages) {
				const match = xfceLocaleMatch(language, locale);
				if (match > 0) return match;
			}
		} else if (this.locale !== undefined) return xfceLocaleMatch(this.locale, locale);
		return 0;
	}

	// xfce-rc-simple.c _xfce_rc_simple_parse on the file's text
	parse(text: string): void {
		for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
			const parsed = XfceRcSimple.parseLine(line);
			if (!parsed) continue;
			if ('section' in parsed) {
				this.group = this.addGroup(parsed.section);
				continue;
			}
			if (parsed.locale === undefined) {
				this.addEntry(parsed.key, parsed.value);
				continue;
			}
			if (this.locale === undefined && !this.languages) continue;
			if (!this.readonly || this.localeMatch(parsed.locale) > 0) this.addEntry(parsed.key, parsed.value, parsed.locale);
		}
	}

	// xfce-rc-simple.c _xfce_rc_simple_read_entry, in the current group
	readEntry(key: string, translated: boolean): string | undefined {
		const entry = this.group.entries.find(item => item.key === key);
		if (!entry) return undefined;
		if (translated && (this.locale !== undefined || this.languages)) {
			for (const language of this.languages ?? [this.locale as string]) {
				if (language === 'C') break;
				let bestMatch = 0;
				let bestValue: string | undefined;
				for (const lentry of entry.locales) {
					const match = xfceLocaleMatch(language, lentry.locale);
					if (match === 50) return lentry.value;
					if (match > bestMatch) {
						bestMatch = match;
						bestValue = lentry.value;
					}
				}
				if (bestValue !== undefined) return bestValue;
			}
		}
		return entry.value;
	}

	// xfce-rc.c xfce_rc_read_bool_entry (g_ascii_strcasecmp), on a file
	// opened alone with xfce_rc_simple_open
	readBoolEntry(key: string, fallback: boolean): boolean {
		const value = this.readEntry(key, true);
		if (value === undefined) return fallback;
		const folded = value.replace(/[A-Z]/g, c => c.toLowerCase());
		return folded === 'true' || folded === 'on' || folded === 'yes';
	}

	// xfce-rc-simple.c _xfce_rc_simple_set_group: an unknown group is added
	setGroup(name: string | null): void {
		this.group = this.addGroup(name ?? nullGroup);
	}

	// xfce-rc-simple.c _xfce_rc_simple_get_entries: the keys of a group, or
	// undefined when the file has no such group
	getEntries(name: string | null): string[] | undefined {
		return this.groups.find(group => group.name === (name ?? nullGroup))?.entries.map(entry => entry.key);
	}

	// xfce-rc-simple.c _xfce_rc_simple_delete_group: the current and the
	// default group are only cleared, any other group is unlinked
	deleteGroup(name: string | null): void {
		const index = this.groups.findIndex(group => group.name === (name ?? nullGroup));
		if (index < 0) return;
		const group = this.groups[index];
		if (this.group === group || group.name === nullGroup) group.entries = [];
		else this.groups.splice(index, 1);
		this.dirty = true;
	}

	// xfce-rc-simple.c _xfce_rc_simple_write_entry, into the current group,
	// which after a parse is the file's last [section]
	writeEntry(key: string, value: string): void {
		this.addEntry(key, value);
		this.dirty = true;
	}

	// xfce-rc-simple.c simple_write_escaped
	static writeEscaped(string: string): string {
		let out = '';
		let i = 0;
		for (; string[i] === ' '; i++) out += '\\ ';
		for (; i < string.length; i++) {
			const c = string[i];
			if (c === ' ') {
				let s = i + 1;
				while (isSpace(string[s])) s++;
				out += s >= string.length ? '\\ ' : ' ';
			} else if (c === '\n') out += '\\n';
			else if (c === '\t') out += '\\t';
			else if (c === '\r') out += '\\r';
			else if (c === '\\') out += '\\\\';
			else out += c;
		}
		return out;
	}

	// xfce-rc-simple.c simple_write, as text
	serialize(): string {
		let out = '';
		for (const group of this.groups) {
			if (!group.entries.length) continue;
			if (group.name !== nullGroup) out += '[' + group.name + ']\n';
			for (const entry of group.entries) {
				out += entry.key + '=' + XfceRcSimple.writeEscaped(entry.value) + '\n';
				for (const lentry of entry.locales) out += entry.key + '[' + lentry.locale + ']=' + XfceRcSimple.writeEscaped(lentry.value) + '\n';
			}
			out += '\n';
		}
		return out;
	}
}

// xfce-resource.c _res_init for XFCE_RESOURCE_CONFIG: the save directory,
// and the search list (save directory, XDG_CONFIG_DIRS, SYSCONFDIR/xdg) of
// absolute entries, trailing slashes removed, duplicates dropped.
export function resourceConfigDirs(env: RcEnv): { save: string; list: string[] } {
	const save = env.XDG_CONFIG_HOME ?? (env.HOME ?? '/') + '/.config';
	const dirs = [save, ...(env.XDG_CONFIG_DIRS ?? '/etc/xdg:/etc/xfce4:/etc/xdg').split(':').filter(dir => dir.startsWith('/')), '/etc/xdg'];
	const list: string[] = [];
	for (const dir of dirs) {
		const trimmed = dir.replace(/\/+$/, '') || '/';
		if (!list.includes(trimmed)) list.push(trimmed);
	}
	return { save, list };
}

// g_build_filename and g_build_path for two elements
function buildPath(dir: string, relative: string): string {
	return dir.replace(/\/+$/, '') + '/' + relative.replace(/^\/+/, '');
}

// xfce-rc-config.c XfceRcConfig: the user file first, then the system files
export class XfceRcConfig {
	readonly save: XfceRcSimple;
	readonly rclist: XfceRcSimple[];
	private readonly files: RcFiles;

	private constructor(save: XfceRcSimple, rclist: XfceRcSimple[], files: RcFiles) {
		this.save = save;
		this.rclist = rclist;
		this.files = files;
	}

	// xfce-rc.c xfce_rc_config_open, xfce-rc-config.c _xfce_rc_config_new
	static async open(files: RcFiles, env: RcEnv, resource: string, readonly: boolean): Promise<XfceRcConfig> {
		const dirs = resourceConfigDirs(env);
		// xfce_resource_save_location (type, resource, FALSE)
		const user = buildPath(dirs.save, resource);
		const systems: XfceRcSimple[] = [];
		let userText: string | undefined;
		// xfce_resource_lookup_all: every existing regular file in list order
		for (const dir of dirs.list) {
			const path = buildPath(dir, resource);
			const text = await files.readFile(path);
			if (text === undefined) continue;
			if (path === user) {
				userText = text;
				continue;
			}
			const simple = new XfceRcSimple(path, true, env);
			simple.parse(text);
			systems.push(simple);
		}
		const save = new XfceRcSimple(user, readonly, env);
		if (userText !== undefined) save.parse(userText);
		return new XfceRcConfig(save, [save, ...systems], files);
	}

	// xfce-rc-config.c _xfce_rc_config_read_entry
	readEntry(key: string, translated: boolean): string | undefined {
		for (const simple of this.rclist) {
			const value = simple.readEntry(key, translated);
			if (value !== undefined) return value;
		}
		return undefined;
	}

	// xfce-rc-config.c _xfce_rc_config_set_group: on every file
	setGroup(name: string | null): void {
		for (const simple of this.rclist) simple.setGroup(name);
	}

	// xfce-rc-config.c _xfce_rc_config_get_entries: the user file's keys, then
	// the system files' keys it does not have
	getEntries(name: string | null): string[] | undefined {
		let result: string[] | undefined;
		for (const simple of this.rclist) {
			const entries = simple.getEntries(name);
			if (entries === undefined) continue;
			if (result === undefined) result = entries;
			else for (const entry of entries) if (!result.includes(entry)) result.push(entry);
		}
		return result;
	}

	// xfce-rc-config.c _xfce_rc_config_delete_group: the user file only
	deleteGroup(name: string | null, _global: boolean): void {
		this.save.deleteGroup(name);
	}

	// xfce-rc.c xfce_rc_read_bool_entry (g_ascii_strcasecmp)
	readBoolEntry(key: string, fallback: boolean): boolean {
		const value = this.readEntry(key, true);
		if (value === undefined) return fallback;
		const folded = value.replace(/[A-Z]/g, c => c.toLowerCase());
		return folded === 'true' || folded === 'on' || folded === 'yes';
	}

	// xfce-rc-config.c _xfce_rc_config_write_entry
	writeEntry(key: string, value: string): void {
		if (!this.save.readonly) this.save.writeEntry(key, value);
	}

	// xfce-rc.c xfce_rc_write_bool_entry
	writeBoolEntry(key: string, value: boolean): void {
		this.writeEntry(key, value ? 'true' : 'false');
	}

	// xfce-rc.c xfce_rc_close: xfce-rc-config.c _xfce_rc_config_flush, then
	// xfce-rc-simple.c _xfce_rc_simple_flush, which writes a temporary file
	// and renames it over the old one (writeFileAtomic here)
	async close(): Promise<void> {
		if (this.save.readonly || !this.save.dirty) return;
		const filename = this.save.filename;
		const dir = filename.slice(0, filename.lastIndexOf('/')) || '/';
		try {
			await this.files.mkdir(dir);
		} catch {
			this.files.log?.('critical', 'libxfce4util', 'Unable to create base directory ' + dir + '. Saving to file ' + filename + ' is likely to fail.');
		}
		try {
			await this.files.writeFileAtomic(filename, this.save.serialize());
			this.save.dirty = false;
		} catch (error) {
			this.files.log?.('critical', 'libxfce4util', 'Unable to open file ' + filename + ' for writing: ' + (error instanceof Error ? error.message : String(error)));
		}
	}
}
