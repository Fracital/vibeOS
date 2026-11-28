// libxfce4util 4.21.0 libxfce4util/xfce-rc.c and xfce-rc-simple.c: the
// read-only XfceRc the manager opens on a desktop file
// (xfce_rc_simple_open, xfce_rc_read_entry, xfce_rc_read_bool_entry).
// SPDX-License-Identifier: LGPL-2.0-or-later
//
// No group is selected after opening, so reads use the group of the last
// section header in the file (_xfce_rc_simple_parse leaves simple->group
// there). Localized keys are never returned under the guest's C locale
// (_xfce_rc_simple_read_entry returns the untranslated value for "C"), so
// they are not stored.

export interface XfceRc {
	readEntry(key: string, fallback?: string): string | undefined;
	readBoolEntry(key: string, fallback: boolean): boolean;
}

const space = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n' || c === '\v' || c === '\f' || c === '\r';

// xfce-rc-simple.c simple_parse_line
function simpleParseLine(line: string): { section?: string; key?: string; value?: string; locale?: string } | undefined {
	let p = 0;
	while (space(line[p])) ++p;
	if (p >= line.length || line[p] === '\n' || line[p] === '#') return;
	if (line[p] === '[') {
		const q = line.lastIndexOf(']');
		if (q > p) return { section: line.slice(p + 1, q) };
		return;
	}
	let q = line.indexOf('=', p + 1);
	if (q < 0) return;
	let r = q + 1;
	for (--q; space(line[q]); --q);
	if (q === p) return;
	let key: string, locale: string | undefined;
	if (line[q] === ']') {
		let s = q - 1;
		while (line[s] !== '[' && s > p) --s;
		if (line[s] !== '[') return;
		key = line.slice(p, s);
		locale = line.slice(s + 1, q);
		if (!key || !locale) return;
	} else key = line.slice(p, q + 1);
	while (space(line[r])) ++r;
	let end = line.length;
	// "\ " at the end of the string is kept
	while (end > r && ((space(line[end - 1]) && line[end - 2] !== '\\') || line[end - 1] === '\r')) --end;
	const raw = line.slice(r, end);
	let value = '';
	for (let i = 0; i < raw.length;) {
		if (raw[i] === '\\') {
			const next = raw[i + 1];
			value += next === ' ' ? ' ' : next === 'n' ? '\n' : next === 't' ? '\t' : next === 'r' ? '\r' : next === '\\' ? '\\' : '\\' + (next ?? '');
			i += 2;
		} else value += raw[i++];
	}
	return { key, value, locale };
}

// xfce-rc.c xfce_rc_simple_open (readonly) over the file's text
export function xfceRcSimpleOpen(text: string): XfceRc {
	const groups = new Map<string, Map<string, string>>([['[NULL]', new Map()]]);
	let group = groups.get('[NULL]')!;
	for (const line of text.split('\n')) {
		const parsed = simpleParseLine(line);
		if (!parsed) continue;
		if (parsed.section !== undefined) {
			let next = groups.get(parsed.section);
			if (!next) groups.set(parsed.section, next = new Map());
			group = next;
			continue;
		}
		if (parsed.key === undefined || parsed.locale !== undefined) continue;
		group.set(parsed.key, parsed.value!);
	}
	const current = group;
	return {
		// xfce-rc.c xfce_rc_read_entry
		readEntry(key, fallback) { return current.get(key) ?? fallback; },
		// xfce-rc.c xfce_rc_read_bool_entry
		readBoolEntry(key, fallback) {
			const value = current.get(key);
			if (value === undefined) return fallback;
			const lower = value.replace(/[A-Z]/g, c => c.toLowerCase());
			return lower === 'true' || lower === 'on' || lower === 'yes';
		},
	};
}
