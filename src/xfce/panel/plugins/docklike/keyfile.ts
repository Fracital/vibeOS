// GLib 2.x glib/gkeyfile.c, the subset Settings.cpp and AppInfos.cpp use:
// g_key_file_load_from_data with G_KEY_FILE_NONE, the typed getters and
// setters and g_key_file_to_data. LGPL-2.1-or-later.
//
// G_KEY_FILE_NONE drops comments and blank lines while loading
// (g_key_file_parse_comment returns early without KEEP_COMMENTS), so a saved
// rc holds only groups and key=value lines, groups separated by one empty
// line, exactly as g_key_file_to_data writes them.

interface Pair { key: string; value: string }
interface Group { name: string; pairs: Pair[] }

export class KeyFile {
	private groups: Group[] = [];

	// g_key_file_load_from_data: a parse error stops the load and keeps what
	// was parsed so far; the callers in Docklike ignore the error
	loadFromData(text: string): boolean {
		this.groups = [];
		let current: Group | undefined;
		for (let line of text.split('\n')) {
			if (line.endsWith('\r')) line = line.slice(0, -1);
			const start = line.replace(/^[\t\n\v\f\r ]+/, '');
			// g_key_file_line_is_comment: blank lines count as comments
			if (start === '' || start.startsWith('#')) continue;
			if (start.startsWith('[')) {
				const close = start.indexOf(']');
				if (close < 0 || start.slice(close + 1).replace(/[ \t]+$/, '') !== '') return false;
				const name = start.slice(1, close);
				if (!name || /[\[\]\x00-\x1f]/.test(name)) return false;
				current = this.groups.find(group => group.name === name);
				if (!current) {
					current = { name, pairs: [] };
					this.groups.push(current);
				}
				continue;
			}
			const equals = start.indexOf('=');
			// "Key file does not start with a group" or a line that is neither
			if (equals <= 0 || !current) return false;
			const key = start.slice(0, equals).replace(/[\t\n\v\f\r ]+$/, '');
			if (!key || key.includes('[') && !/^[^\[\]]+\[[^\[\]]+\]$/.test(key)) return false;
			const value = start.slice(equals + 1).replace(/^[\t\n\v\f\r ]+/, '');
			current.pairs.push({ key, value });
		}
		return true;
	}

	// g_key_file_to_data
	toData(): string {
		let data = '';
		for (const group of this.groups) {
			if (data.length >= 2 && data[data.length - 2] !== '\n') data += '\n';
			data += '[' + group.name + ']\n';
			for (const pair of group.pairs) data += pair.key + '=' + pair.value + '\n';
		}
		return data;
	}

	hasGroup(name: string): boolean {
		return this.groups.some(group => group.name === name);
	}

	getGroups(): string[] {
		return this.groups.map(group => group.name);
	}

	// g_key_file_lookup_key_value_pair: the lookup map holds the last pair
	// parsed for a key, so a duplicate key reads and writes its last line
	private lookup(group: string, key: string): Pair | undefined {
		const pairs = this.groups.find(g => g.name === group)?.pairs;
		if (!pairs) return undefined;
		for (let i = pairs.length - 1; i >= 0; i--) if (pairs[i].key === key) return pairs[i];
		return undefined;
	}

	// g_key_file_get_value
	getValue(group: string, key: string): string | undefined {
		return this.lookup(group, key)?.value;
	}

	// g_key_file_set_value: a missing group is appended, a missing key goes
	// after the group's last pair (g_key_file_add_key)
	setValue(group: string, key: string, value: string): void {
		const pair = this.lookup(group, key);
		if (pair) {
			pair.value = value;
			return;
		}
		let target = this.groups.find(g => g.name === group);
		if (!target) {
			target = { name: group, pairs: [] };
			this.groups.push(target);
		}
		target.pairs.push({ key, value });
	}

	// g_key_file_get_string: g_key_file_parse_value_as_string without pieces
	getString(group: string, key: string): string | null {
		const value = this.getValue(group, key);
		if (value === undefined) return null;
		return parseValueAsString(value, false)?.value ?? null;
	}

	setString(group: string, key: string, value: string): void {
		this.setValue(group, key, parseStringAsValue(value, false));
	}

	// g_key_file_get_string_list
	getStringList(group: string, key: string): string[] | null {
		const value = this.getValue(group, key);
		if (value === undefined) return null;
		return parseValueAsString(value, true)?.pieces ?? null;
	}

	// g_key_file_set_string_list: every item, separator included, ends in ';'
	setStringList(group: string, key: string, list: readonly string[]): void {
		this.setValue(group, key, list.map(item => parseStringAsValue(item, true) + ';').join(''));
	}

	// g_key_file_get_boolean: an error reads as FALSE
	getBoolean(group: string, key: string): boolean {
		const value = this.getValue(group, key);
		return value === undefined ? false : parseValueAsBoolean(value) ?? false;
	}

	setBoolean(group: string, key: string, value: boolean): void {
		this.setValue(group, key, value ? 'true' : 'false');
	}

	// g_key_file_get_integer: an error reads as 0
	getInteger(group: string, key: string): number {
		const value = this.getValue(group, key);
		return value === undefined ? 0 : parseValueAsInteger(value) ?? 0;
	}

	setInteger(group: string, key: string, value: number): void {
		this.setValue(group, key, String(Math.trunc(value) | 0));
	}

	// g_key_file_get_double: an error reads as 0
	getDouble(group: string, key: string): number {
		const value = this.getValue(group, key);
		return value === undefined ? 0 : parseValueAsDouble(value) ?? 0;
	}

	setDouble(group: string, key: string, value: number): void {
		this.setValue(group, key, asciiDtostr(value));
	}
}

// g_key_file_parse_value_as_string. With pieces, every unescaped separator
// ends a piece (empty ones included) and a non-empty remainder is the last
// piece. An invalid escape or a trailing backslash is an error.
export function parseValueAsString(value: string, pieces: boolean): { value: string; pieces: string[] } | null {
	let out = '', piece = '';
	const list: string[] = [];
	for (let i = 0; i < value.length; i++) {
		let c = value[i];
		if (c === '\\') {
			i++;
			if (i >= value.length) return null;
			const next = value[i];
			if (next === 's') c = ' ';
			else if (next === 'n') c = '\n';
			else if (next === 't') c = '\t';
			else if (next === 'r') c = '\r';
			else if (next === '\\') c = '\\';
			else if (pieces && next === ';') c = ';';
			else return null;
			out += c;
			piece += c;
			continue;
		}
		out += c;
		if (pieces && c === ';') {
			list.push(piece);
			piece = '';
		} else piece += c;
	}
	if (pieces && piece !== '') list.push(piece);
	return { value: out, pieces: list };
}

// g_key_file_parse_string_as_value: leading spaces become \s, tabs, line
// ends and backslashes are always escaped, and the separator in lists
export function parseStringAsValue(text: string, escapeSeparator: boolean): string {
	let out = '', leading = true;
	for (const c of text) {
		if (c === ' ') out += leading ? '\\s' : ' ';
		else {
			leading = false;
			if (c === '\n') out += '\\n';
			else if (c === '\t') out += '\\t';
			else if (c === '\r') out += '\\r';
			else if (c === '\\') out += '\\\\';
			else if (escapeSeparator && c === ';') out += '\\;';
			else out += c;
		}
	}
	return out;
}

// g_key_file_parse_value_as_boolean: trailing whitespace does not count
export function parseValueAsBoolean(value: string): boolean | null {
	const trimmed = value.replace(/[\t\n\v\f\r ]+$/, '');
	if (trimmed === 'true' || trimmed === '1') return true;
	if (trimmed === 'false' || trimmed === '0') return false;
	return null;
}

// g_key_file_parse_value_as_integer: strtol base 10, then the next
// character must end the value or be whitespace, and the long must fit gint
export function parseValueAsInteger(value: string): number | null {
	if (value === '') return null;
	const match = /^[\t\n\v\f\r ]*([+-]?\d+)/.exec(value);
	const rest = match ? value.slice(match[0].length) : value;
	if (rest !== '' && !/^[\t\n\v\f\r ]/.test(rest)) return null;
	if (!match) return 0;
	const number = Number(match[1]);
	if (number > 2147483647 || number < -2147483648) return null;
	return number;
}

// g_key_file_parse_value_as_double: g_ascii_strtod must consume everything
export function parseValueAsDouble(value: string): number | null {
	const match = /^[\t\n\v\f\r ]*([+-]?)(inf(?:inity)?|nan|0x[0-9a-f]*\.?[0-9a-f]*(?:p[+-]?\d+)?|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)$/i.exec(value);
	if (!match) return null;
	const sign = match[1] === '-' ? -1 : 1;
	const body = match[2].toLowerCase();
	if (body.startsWith('inf')) return sign * Infinity;
	if (body === 'nan') return NaN;
	if (body.startsWith('0x')) {
		const hex = /^0x([0-9a-f]*)\.?([0-9a-f]*)(?:p([+-]?\d+))?$/.exec(body);
		if (!hex || !hex[1] && !hex[2]) return null;
		let mantissa = parseInt(hex[1] || '0', 16);
		for (let i = 0; i < hex[2].length; i++) mantissa += parseInt(hex[2][i], 16) / 16 ** (i + 1);
		return sign * mantissa * 2 ** Number(hex[3] ?? 0);
	}
	return sign * Number(body);
}

// g_ascii_dtostr: "%.17g" in the C locale
export function asciiDtostr(value: number): string {
	if (Number.isNaN(value)) return 'nan';
	if (!Number.isFinite(value)) return value < 0 ? '-inf' : 'inf';
	if (value === 0) return Object.is(value, -0) ? '-0' : '0';
	const exponent = Math.floor(Math.log10(Math.abs(Number(value.toPrecision(17)))));
	if (exponent < -4 || exponent >= 17) {
		const [mantissa, power] = value.toExponential(16).split('e');
		const trimmed = mantissa.includes('.') ? mantissa.replace(/0+$/, '').replace(/\.$/, '') : mantissa;
		const sign = power.startsWith('-') ? '-' : '+';
		return trimmed + 'e' + sign + power.replace(/^[+-]/, '').padStart(2, '0');
	}
	const fixed = value.toFixed(Math.max(0, 16 - exponent));
	return fixed.includes('.') ? fixed.replace(/0+$/, '').replace(/\.$/, '') : fixed;
}
