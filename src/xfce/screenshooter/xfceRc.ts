// libxfce4util 4.21.0 libxfce4util/xfce-rc-simple.c and xfce-rc.c, the
// XfceRcSimple subset xfce4-screenshooter uses (LGPL-2.0-or-later).
interface Entry { key: string; value: string; locales: [locale: string, value: string][] }
interface Group { name: string | null; entries: Entry[] }
const isSpace = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n' || c === '\v' || c === '\f' || c === '\r';
type Parsed = {section: string} | {key: string; value: string; locale: string | null} | null;
// simple_parse_line, including its unescaping of \ , \n, \t, \r and \\.
export function simpleParseLine(line: string): Parsed {
	let p = 0;
	while (isSpace(line[p])) p++;
	if (p >= line.length || line[p] === '#') return null;
	if (line[p] === '[') {
		const q = line.lastIndexOf(']');
		if (q > p) return {section: line.slice(p + 1, q)};
		return null;
	}
	const eq = line.indexOf('=', p + 1);
	if (eq < 0) return null;
	let r = eq + 1, q = eq - 1;
	while (isSpace(line[q])) q--;
	// upstream rejects a key that ends where it starts, so one-letter keys too
	if (q === p) return null;
	let key: string, locale: string | null = null;
	if (line[q] === ']') {
		let s = q - 1;
		while (line[s] !== '[' && s > p) s--;
		if (line[s] !== '[') return null;
		key = line.slice(p, s);
		locale = line.slice(s + 1, q);
		if (!key || !locale) return null;
	} else key = line.slice(p, q + 1);
	while (isSpace(line[r])) r++;
	let end = line.length;
	while (end > r && ((isSpace(line[end - 1]) && line[end - 2] !== '\\') || line[end - 1] === '\r')) end--;
	const raw = line.slice(r, end);
	let value = '';
	for (let i = 0; i < raw.length;) {
		if (raw[i] === '\\') {
			const next = raw[i + 1];
			if (next === ' ') value += ' ';
			else if (next === 'n') value += '\n';
			else if (next === 't') value += '\t';
			else if (next === 'r') value += '\r';
			else if (next === '\\') value += '\\';
			else value += '\\' + (next ?? '');
			i += 2;
		} else value += raw[i++];
	}
	return {key, value, locale};
}
export function simpleWriteEscaped(string: string): string {
	let out = '', i = 0;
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
export class XfceRcSimple {
	private readonly groups: Group[] = [{name: null, entries: []}];
	private group: Group = this.groups[0];
	dirty = false;
	readonly readonly: boolean;
	// xfce_rc_simple_open: a missing file is an empty rc; a localized entry
	// is kept only in a writable rc, since the session runs in the C locale.
	constructor(text: string | null, readonly: boolean) {
		this.readonly = readonly;
		if (text === null) return;
		const lines = text.split('\n');
		if (lines.at(-1) === '') lines.pop();
		for (const line of lines) {
			const parsed = simpleParseLine(line);
			if (!parsed) continue;
			if ('section' in parsed) { this.group = this.addGroup(parsed.section); continue; }
			if (parsed.locale !== null && readonly) continue;
			this.addEntry(parsed.key, parsed.value, parsed.locale);
		}
	}
	private addGroup(name: string): Group {
		const found = this.groups.find(g => g.name === name);
		if (found) return found;
		const group = {name, entries: []};
		this.groups.push(group);
		return group;
	}
	private addEntry(key: string, value: string, locale: string | null): void {
		let entry = this.group.entries.find(e => e.key === key);
		if (!entry) {
			entry = {key, value, locales: []};
			this.group.entries.push(entry);
			if (locale === null) return;
		}
		if (locale === null) { entry.value = value; return; }
		const existing = entry.locales.find(([l]) => l === locale);
		if (existing) { existing[1] = value; return; }
		let at = entry.locales.length;
		for (let i = entry.locales.length - 1; i >= 0; i--) {
			if (entry.locales[i][0] < locale) { at = i + 1; break; }
		}
		entry.locales.splice(at, 0, [locale, value]);
	}
	readEntry(key: string, fallback: string): string;
	readEntry(key: string, fallback: string | null): string | null;
	readEntry(key: string, fallback: string | null): string | null {
		return this.group.entries.find(e => e.key === key)?.value ?? fallback;
	}
	// strtol (value, &end, 10) on a 32-bit long; only ERANGE gives the fallback.
	readIntEntry(key: string, fallback: number): number {
		const value = this.readEntry(key, null);
		if (value === null) return fallback;
		const match = /^[ \t\n\v\f\r]*([+-]?)([0-9]*)/.exec(value)!;
		if (!match[2]) return 0;
		const result = BigInt(match[1] + match[2]);
		if (result < -2147483648n || result > 2147483647n) return fallback;
		return Number(result);
	}
	readBoolEntry(key: string, fallback: boolean): boolean {
		const value = this.readEntry(key, null);
		if (value === null) return fallback;
		return ['true', 'on', 'yes'].includes(value.toLowerCase());
	}
	writeEntry(key: string, value: string): void { this.addEntry(key, value, null); this.dirty = true; }
	writeIntEntry(key: string, value: number): void { this.writeEntry(key, String(value | 0)); }
	writeBoolEntry(key: string, value: boolean): void { this.writeEntry(key, value ? 'true' : 'false'); }
	deleteEntry(key: string): void {
		const at = this.group.entries.findIndex(e => e.key === key);
		if (at < 0) return;
		this.group.entries.splice(at, 1);
		this.dirty = true;
	}
	// simple_write
	serialize(): string {
		let out = '';
		for (const group of this.groups) {
			if (!group.entries.length) continue;
			if (group.name !== null) out += '[' + group.name + ']\n';
			for (const entry of group.entries) {
				out += entry.key + '=' + simpleWriteEscaped(entry.value) + '\n';
				for (const [locale, value] of entry.locales) out += entry.key + '[' + locale + ']=' + simpleWriteEscaped(value) + '\n';
			}
			out += '\n';
		}
		return out;
	}
}
