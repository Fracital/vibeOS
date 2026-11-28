// BusyBox 1.37.0, libbb/compare_string_array.c (GPL-2.0-or-later).
// Ported: is_prefixed_with, is_suffixed_with, index_in_str_array,
// index_in_strings, index_in_substrings, nth_string. Excluded: #ifdef
// UNUSED index_in_substr_array and yesno, the unit tests.
// STRINGS is the C form "one\0two\0\0"; a returned pointer is the tail.

const at = (s: string, i: number): string => (i < s.length ? s[i] : '\0');
const cstr = (s: string): string => {
	const n = s.indexOf('\0');
	return n < 0 ? s : s.slice(0, n);
};

export function is_prefixed_with(string: string, key: string): string | null {
	let i = 0;
	while (at(key, i) !== '\0') {
		if (at(key, i) !== at(string, i)) return null;
		i++;
	}
	return string.slice(i);
}

export function is_suffixed_with(string: string, key: string): string | null {
	string = cstr(string);
	key = cstr(key);
	const len_diff = string.length - key.length;
	if (len_diff >= 0) {
		const tail = string.slice(len_diff);
		if (tail === key) return tail;
	}
	return null;
}

export function index_in_str_array(string_array: string[], key: string): number {
	key = cstr(key);
	for (let i = 0; i < string_array.length; i++) if (cstr(string_array[i]) === key) return i;
	return -1;
}

export function index_in_strings(strings: string, key: string): number {
	let idx = 0, p = 0;
	while (at(strings, p) !== '\0') {
		for (let j = 0; at(strings, p) === at(key, j); ++j) {
			if (at(strings, p++) === '\0') return idx;
		}
		while (at(strings, p++) !== '\0') continue;
		idx++;
	}
	return -1;
}

export function index_in_substrings(strings: string, key: string): number {
	let matched_idx = -1;
	key = cstr(key);
	const len = key.length;
	if (len) {
		let idx = 0, p = 0;
		while (at(strings, p) !== '\0') {
			const end = strings.indexOf('\0', p);
			const s = strings.slice(p, end < 0 ? strings.length : end);
			if (s.slice(0, len) === key) {
				if (s.length === len) return idx;
				if (matched_idx >= 0) return -1;
				matched_idx = idx;
			}
			p += s.length + 1;
			idx++;
		}
	}
	return matched_idx;
}

// the Nth string of STRINGS (the C pointer: the tail of STRINGS)
export function nth_string(strings: string, n: number): string {
	let p = 0;
	while (n) {
		if (at(strings, p++) === '\0') {
			if (at(strings, p) === '\0') break;
			n--;
		}
	}
	return cstr(strings.slice(p));
}
