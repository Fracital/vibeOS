// Emit 3rdparty/widecharWidth.ts from fastfetch 2.71.0
// src/3rdparty/widecharwidth/widechar_width_c.h (Unicode 17.0.0 tables).
import { readFileSync, writeFileSync } from 'node:fs';
const [src, out] = process.argv.slice(2);
const h = readFileSync(src, 'utf8');
const tables = {};
for (const m of h.matchAll(/static const struct widechar_range widechar_(\w+)_table\[\] = \{([\s\S]*?)\};/g)) {
	tables[m[1]] = [...m[2].matchAll(/\{0x([0-9A-Fa-f]+), 0x([0-9A-Fa-f]+)\}/g)].map(r => [parseInt(r[1], 16), parseInt(r[2], 16)]);
}
const order = ['ascii', 'private', 'nonprint', 'nonchar', 'combining', 'combiningletters', 'doublewide', 'ambiguous', 'unassigned', 'widened'];
for (const k of order) if (!tables[k]) throw Error('missing table ' + k);
let ts = '// widechar_width_c.h for Unicode 17.0.0 (ridiculousfish/widecharwidth), as\n// vendored in fastfetch 2.71.0 src/3rdparty/widecharwidth. Generated data.\n';
ts += 'type R = readonly (readonly [number, number])[];\n';
for (const k of order) ts += 'const ' + k + ': R = ' + JSON.stringify(tables[k]) + ';\n';
ts += `export const widechar_nonprint = -1, widechar_combining = -2, widechar_ambiguous = -3, widechar_private_use = -4, widechar_unassigned = -5, widechar_widened_in_9 = -6, widechar_non_character = -7;
function inTable(arr: R, c: number): boolean {
	let lo = 0, hi = arr.length;
	if (c < arr[0][0]) return false;
	if (c > arr[arr.length - 1][1]) return false;
	for (;;) {
		const mid = Math.floor((hi - lo) / 2) + lo;
		if (c >= arr[mid][0] && c <= arr[mid][1]) return true;
		if (mid === lo) return false;
		if (c < arr[mid][0]) hi = mid; else lo = mid;
	}
}
export function widechar_wcwidth(c: number): number {
	if (inTable(ascii, c)) return 1;
	if (inTable(private_, c)) return widechar_private_use;
	if (inTable(nonprint, c)) return widechar_nonprint;
	if (inTable(nonchar, c)) return widechar_non_character;
	if (inTable(combining, c)) return widechar_combining;
	if (inTable(combiningletters, c)) return widechar_combining;
	if (inTable(doublewide, c)) return 2;
	if (inTable(ambiguous, c)) return widechar_ambiguous;
	if (inTable(unassigned, c)) return widechar_unassigned;
	if (inTable(widened, c)) return widechar_widened_in_9;
	return 1;
}
`;
writeFileSync(out, ts.replace('const private: R', 'const private_: R'));
