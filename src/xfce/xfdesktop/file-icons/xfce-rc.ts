// XfceRc reader used by the xfdesktop 37729c47 icon and migration code.
// SPDX-License-Identifier: GPL-2.0-or-later
// XfceRcSimple (libxfce4util 4.21.0), not GKeyFile: invalid lines
// are skipped, trailing whitespace is trimmed, unknown escapes preserved,
// and locale matching removes rightmost locale components only.
type RcEntry = {value: string; localized: Map<string, string>};

export function readXfceRc(contents: Uint8Array, locale: string, language?: string): Map<string, Map<string, string>> {
	const groups = new Map<string, Map<string, RcEntry>>();
	let entries = new Map<string, RcEntry>();
	groups.set('[NULL]', entries);
	const locales = language === undefined ? [locale] : language.split(':');
	const match = (requested: string, candidate: string): number => {
		if (requested === candidate) return 50;
		if (!requested.startsWith(candidate)) return 0;
		return ({'@': 3, '.': 2, '_': 1} as Record<string, number>)[requested[candidate.length]] ?? 0;
	};
	const white = /[ \t\n\r\v\f]/;
	for (let line of new TextDecoder('utf-8', {ignoreBOM:true}).decode(contents).split('\n')) {
		line = line.split('\0', 1)[0].replace(/^[ \t\r\v\f]+/, '');
		if (!line || line.startsWith('#')) continue;
		if (line.startsWith('[')) {
			const end = line.lastIndexOf(']');
			if (end >= 1) {
				const group = line.slice(1, end);
				entries = groups.get(group) ?? new Map();
				groups.set(group, entries);
			}
			continue;
		}
		const eq = line.indexOf('=', 1);
		if (eq < 0) continue;
		let key = line.slice(0, eq).replace(/[ \t\r\v\f]+$/, '');
		if (key.length <= 1) continue;
		let translated: string | undefined;
		if (key.endsWith(']')) {
			const start = key.lastIndexOf('[');
			if (start <= 0 || start === key.length - 2) continue;
			translated = key.slice(start + 1, -1);
			key = key.slice(0, start);
			if (!locales.some(requested => match(requested, translated!) > 0) || (language === undefined && ['C', 'POSIX'].includes(locale))) continue;
		}
		let value = line.slice(eq + 1).replace(/^[ \t\r\v\f]+/, '');
		while (value && (value.endsWith('\r') || (white.test(value.at(-1)!) && value.at(-2) !== '\\'))) value = value.slice(0, -1);
		const escapes: Record<string, string> = {' ': ' ', n: '\n', t: '\t', r: '\r', '\\': '\\'};
		value = value.replace(/\\(.)/g, (whole, ch: string) => escapes[ch] ?? whole);
		let entry = entries.get(key);
		if (!entry) {
			entry = {value, localized: new Map()};
			entries.set(key, entry);
		}
		if (translated === undefined) entry.value = value;
		else entry.localized.set(translated, value);
	}
	const result = new Map<string, Map<string, string>>();
	for (const [group, entries] of groups) {
		const fields = new Map<string, string>();
		for (const [key, entry] of entries) {
			let value = entry.value;
			for (const requested of locales) {
				if (requested === 'C') break;
				let best = 0, bestValue: string | undefined;
				for (const candidate of [...entry.localized.keys()].sort()) {
					const score = match(requested, candidate);
					if (score > best) { best = score; bestValue = entry.localized.get(candidate); }
				}
				if (bestValue !== undefined) { value = bestValue; break; }
			}
			fields.set(key, value);
		}
		result.set(group, fields);
	}
	return result;
}
