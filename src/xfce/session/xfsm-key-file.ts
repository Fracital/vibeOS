// GLib GKeyFile subset used by xfce4-session f6e8535b's xfsm-properties.c
// and xfsm-manager.c. The upstream separator is comma, not semicolon.
import type { KeyFile } from './xfsm-properties.ts';

const unescapeValue = (value: string, list: boolean): string | undefined => {
	let result = '';
	for (let i = 0; i < value.length; i++) {
		const ch = value[i];
		if (ch !== '\\') { result += ch; continue; }
		switch (value[++i]) {
			case 's': result += ' '; break;
			case 'n': result += '\n'; break;
			case 't': result += '\t'; break;
			case 'r': result += '\r'; break;
			case '\\': result += '\\'; break;
			case ',': if (!list) return; result += ','; break;
			default: return;
		}
	}
	return result;
};
const escapeValue = (value: string, list: boolean): string => {
	let result = '';
	for (let i = 0; i < value.length; i++) {
		const ch = value[i];
		switch (ch) {
			case '\\': result += '\\\\'; break;
			case '\n': result += '\\n'; break;
			case '\t': result += '\\t'; break;
			case '\r': result += '\\r'; break;
			case ',': result += list ? '\\,' : ','; break;
			case ' ': result += i === 0 || result === '\\s'.repeat(i) ? '\\s' : ' '; break;
			default: result += ch;
		}
	}
	return result;
};

export class XfsmKeyFile implements KeyFile {
	private readonly groups = new Map<string, Map<string, string>>();

	static parse(text: string): XfsmKeyFile {
		const file = new XfsmKeyFile();
		let group: string | undefined;
		for (const original of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
			const line = original.trimStart();
			if (!line || line.startsWith('#')) continue;
			const header = /^\[([^\[\]]+)\]\s*$/.exec(line);
			if (header) {
				group = header[1];
				if (!file.groups.has(group)) file.groups.set(group, new Map());
				continue;
			}
			const eq = line.indexOf('=');
			if (eq < 1 || group === undefined) throw new Error('Invalid Xfce session key file');
			const key = line.slice(0, eq).trimEnd();
			if (!key) throw new Error('Empty Xfce session key');
			file.setRaw(group, key, line.slice(eq + 1).trimStart());
		}
		return file;
	}

	// g_key_file_to_data for a file loaded with G_KEY_FILE_NONE: adding a
	// group puts one blank line after the group before it, so groups are
	// separated by a blank line and the last group ends the file.
	serialize(): string {
		return [...this.groups].map(([group, values]) =>
			'[' + group + ']\n' + [...values].map(([key, value]) => key + '=' + value + '\n').join('')).join('\n');
	}

	private setRaw(group: string, key: string, value: string): void {
		if (/[\[\]\r\n]/.test(group) || /[=\r\n]/.test(key)) throw new Error('Invalid Xfce session key or group');
		let values = this.groups.get(group);
		if (!values) this.groups.set(group, values = new Map());
		values.set(key, value);
	}
	private getRaw(group: string, key: string): string | undefined { return this.groups.get(group)?.get(key); }

	getGroups(): string[] { return [...this.groups.keys()]; }

	removeGroup(group: string): void { this.groups.delete(group); }

	replaceGroupFrom(source: XfsmKeyFile, group: string): void {
		this.removeGroup(group);
		const values = source.groups.get(group);
		if (values) this.groups.set(group, new Map(values));
	}

	getString(group: string, key: string): string | undefined {
		const raw = this.getRaw(group, key);
		return raw === undefined ? undefined : unescapeValue(raw, false);
	}

	getStringList(group: string, key: string): string[] | undefined {
		const raw = this.getRaw(group, key);
		if (raw === undefined) return;
		const list: string[] = [];
		let start = 0;
		for (let i = 0; i < raw.length; i++) {
			if (raw[i] === '\\') { i++; continue; }
			if (raw[i] !== ',') continue;
			const value = unescapeValue(raw.slice(start, i), true);
			if (value === undefined) return;
			list.push(value);
			start = i + 1;
		}
		if (start < raw.length) {
			const value = unescapeValue(raw.slice(start), true);
			if (value === undefined) return;
			list.push(value);
		}
		return list;
	}

	getInteger(group: string, key: string): number | undefined {
		const raw = this.getRaw(group, key)?.trim();
		if (raw === undefined || !/^[+-]?\d+$/.test(raw)) return;
		const value = Number(raw);
		return value >= -2147483648 && value <= 2147483647 ? value : undefined;
	}

	setString(group: string, key: string, value: string): void { this.setRaw(group, key, escapeValue(value, false)); }
	setStringList(group: string, key: string, value: string[]): void {
		this.setRaw(group, key, value.map(s => escapeValue(s, true) + ',').join(''));
	}
	setInteger(group: string, key: string, value: number): void {
		this.setRaw(group, key, Math.trunc(value).toString());
	}
}
