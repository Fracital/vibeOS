// GTK 3.24.53 gdk/gdkkeys.c, gdk/gdkkeynames.c and gdk/gdkkeyuni.c (f90db028): keyval names
// and case conversion, as gtk_accelerator_parse and gtk_accelerator_name
// use them for accels.scm.
// Copyright (C) 2000 Red Hat, Inc. SPDX-License-Identifier: LGPL-2.1-or-later.
import { gdk_keys_by_keyval as table } from './keyname-table';
import { gdk_unicode_to_keysym_tab as keyuni } from './gdkkeyuni-table';

interface GdkKey { keyval: number; name: string }
const gdk_keys_by_keyval: GdkKey[] = table.split('\n').map(line => {
	const space = line.indexOf(' ');
	return {keyval: parseInt(line.slice(0, space), 16), name: line.slice(space + 1)};
});
// gdk_keys_by_name is sorted by strcmp and its names are unique, so a
// bsearch over it finds exactly what this map finds.
const gdk_keys_by_name = new Map(gdk_keys_by_keyval.map(key => [key.name, key.keyval]));
export const GDK_KEY_VoidSymbol = 0xffffff;

// gdk_keys_keyval_compare: int subtraction of two guints.
const gdk_keys_keyval_compare = (keyval: number, base: GdkKey) => ((keyval | 0) - (base.keyval | 0)) | 0;

// glibc bsearch. The table's last entry (VoidSymbol) is out of order, so
// the probe sequence itself decides which keyvals are found.
function bsearch(keyval: number): number {
	let l = 0, u = gdk_keys_by_keyval.length;
	while (l < u) {
		const idx = (l + u) >>> 1;
		const comparison = gdk_keys_keyval_compare(keyval, gdk_keys_by_keyval[idx]);
		if (comparison < 0) u = idx;
		else if (comparison > 0) l = idx + 1;
		else return idx;
	}
	return -1;
}

// gdkkeynames.c _gdk_keyval_name
export function gdk_keyval_name(keyval: number): string | null {
	keyval >>>= 0;
	if (((keyval & 0xff000000) >>> 0) === 0x01000000) return 'U+' + (keyval & 0x00ffffff).toString(16).toUpperCase().padStart(4, '0');
	let found = bsearch(keyval);
	if (found >= 0) {
		while (found > 0 && gdk_keys_by_keyval[found - 1].keyval === keyval) found--;
		return gdk_keys_by_keyval[found].name;
	}
	if (keyval !== 0) return '0x' + keyval.toString(16);
	return null;
}

// gdkkeynames.c _gdk_keyval_from_name
export function gdk_keyval_from_name(keyval_name: string): number {
	if (keyval_name.startsWith('XF86')) keyval_name = keyval_name.slice(4);
	return gdk_keys_by_name.get(keyval_name) ?? GDK_KEY_VoidSymbol;
}

const K = (name: string): number => {
	const keyval = gdk_keys_by_name.get(name);
	if (keyval === undefined) throw Error('No GDK keysym ' + name);
	return keyval;
};

const gdk_unicode_to_keysym = keyuni.split(',').map(pair => {
	const space = pair.indexOf(' ');
	return {keysym: parseInt(pair.slice(0, space), 16), ucs: parseInt(pair.slice(space + 1), 16)};
});

// gdkkeyuni.c gdk_unicode_to_keyval
export function gdk_unicode_to_keyval(wc: number): number {
	if ((wc >= 0x0020 && wc <= 0x007e) || (wc >= 0x00a0 && wc <= 0x00ff)) return wc;
	let min = 0, max = gdk_unicode_to_keysym.length - 1;
	while (max >= min) {
		const mid = Math.trunc((min + max) / 2);
		if (gdk_unicode_to_keysym[mid].ucs < wc) min = mid + 1;
		else if (gdk_unicode_to_keysym[mid].ucs > wc) max = mid - 1;
		else return gdk_unicode_to_keysym[mid].keysym;
	}
	return (wc | 0x01000000) >>> 0;
}

// g_unichar_tolower and g_unichar_toupper: the simple case mapping. The
// only code point whose full mapping is longer (U+0130) maps simply to its
// first code point.
const g_unichar_tolower = (c: number) => c > 0x10ffff ? c : String.fromCodePoint(c).toLowerCase().codePointAt(0)!;
const g_unichar_toupper = (c: number) => {
	if (c > 0x10ffff) return c;
	const upper = String.fromCodePoint(c).toUpperCase();
	return [...upper].length === 1 ? upper.codePointAt(0)! : c;
};

// gdkkeys.c gdk_keyval_convert_case
export function gdk_keyval_convert_case(symbol: number): { lower: number; upper: number } {
	let xlower = symbol, xupper = symbol;
	if (((symbol & 0xff000000) >>> 0) === 0x01000000) {
		return {lower: gdk_unicode_to_keyval(g_unichar_tolower(symbol & 0x00ffffff)), upper: gdk_unicode_to_keyval(g_unichar_toupper(symbol & 0x00ffffff))};
	}
	switch (symbol >>> 8) {
		case 0:
			if (symbol >= K('A') && symbol <= K('Z')) xlower += K('a') - K('A');
			else if (symbol >= K('a') && symbol <= K('z')) xupper -= K('a') - K('A');
			else if (symbol >= K('Agrave') && symbol <= K('Odiaeresis')) xlower += K('agrave') - K('Agrave');
			else if (symbol >= K('agrave') && symbol <= K('odiaeresis')) xupper -= K('agrave') - K('Agrave');
			else if (symbol >= K('Ooblique') && symbol <= K('Thorn')) xlower += K('oslash') - K('Ooblique');
			else if (symbol >= K('oslash') && symbol <= K('thorn')) xupper -= K('oslash') - K('Ooblique');
			break;
		case 1:
			if (symbol === K('Aogonek')) xlower = K('aogonek');
			else if (symbol >= K('Lstroke') && symbol <= K('Sacute')) xlower += K('lstroke') - K('Lstroke');
			else if (symbol >= K('Scaron') && symbol <= K('Zacute')) xlower += K('scaron') - K('Scaron');
			else if (symbol >= K('Zcaron') && symbol <= K('Zabovedot')) xlower += K('zcaron') - K('Zcaron');
			else if (symbol === K('aogonek')) xupper = K('Aogonek');
			else if (symbol >= K('lstroke') && symbol <= K('sacute')) xupper -= K('lstroke') - K('Lstroke');
			else if (symbol >= K('scaron') && symbol <= K('zacute')) xupper -= K('scaron') - K('Scaron');
			else if (symbol >= K('zcaron') && symbol <= K('zabovedot')) xupper -= K('zcaron') - K('Zcaron');
			else if (symbol >= K('Racute') && symbol <= K('Tcedilla')) xlower += K('racute') - K('Racute');
			else if (symbol >= K('racute') && symbol <= K('tcedilla')) xupper -= K('racute') - K('Racute');
			break;
		case 2:
			if (symbol >= K('Hstroke') && symbol <= K('Hcircumflex')) xlower += K('hstroke') - K('Hstroke');
			else if (symbol >= K('Gbreve') && symbol <= K('Jcircumflex')) xlower += K('gbreve') - K('Gbreve');
			else if (symbol >= K('hstroke') && symbol <= K('hcircumflex')) xupper -= K('hstroke') - K('Hstroke');
			else if (symbol >= K('gbreve') && symbol <= K('jcircumflex')) xupper -= K('gbreve') - K('Gbreve');
			else if (symbol >= K('Cabovedot') && symbol <= K('Scircumflex')) xlower += K('cabovedot') - K('Cabovedot');
			else if (symbol >= K('cabovedot') && symbol <= K('scircumflex')) xupper -= K('cabovedot') - K('Cabovedot');
			break;
		case 3:
			if (symbol >= K('Rcedilla') && symbol <= K('Tslash')) xlower += K('rcedilla') - K('Rcedilla');
			else if (symbol >= K('rcedilla') && symbol <= K('tslash')) xupper -= K('rcedilla') - K('Rcedilla');
			else if (symbol === K('ENG')) xlower = K('eng');
			else if (symbol === K('eng')) xupper = K('ENG');
			else if (symbol >= K('Amacron') && symbol <= K('Umacron')) xlower += K('amacron') - K('Amacron');
			else if (symbol >= K('amacron') && symbol <= K('umacron')) xupper -= K('amacron') - K('Amacron');
			break;
		case 6:
			if (symbol >= K('Serbian_DJE') && symbol <= K('Serbian_DZE')) xlower -= K('Serbian_DJE') - K('Serbian_dje');
			else if (symbol >= K('Serbian_dje') && symbol <= K('Serbian_dze')) xupper += K('Serbian_DJE') - K('Serbian_dje');
			else if (symbol >= K('Cyrillic_YU') && symbol <= K('Cyrillic_HARDSIGN')) xlower -= K('Cyrillic_YU') - K('Cyrillic_yu');
			else if (symbol >= K('Cyrillic_yu') && symbol <= K('Cyrillic_hardsign')) xupper += K('Cyrillic_YU') - K('Cyrillic_yu');
			break;
		case 7:
			if (symbol >= K('Greek_ALPHAaccent') && symbol <= K('Greek_OMEGAaccent')) xlower += K('Greek_alphaaccent') - K('Greek_ALPHAaccent');
			else if (symbol >= K('Greek_alphaaccent') && symbol <= K('Greek_omegaaccent') && symbol !== K('Greek_iotaaccentdieresis') && symbol !== K('Greek_upsilonaccentdieresis')) xupper -= K('Greek_alphaaccent') - K('Greek_ALPHAaccent');
			else if (symbol >= K('Greek_ALPHA') && symbol <= K('Greek_OMEGA')) xlower += K('Greek_alpha') - K('Greek_ALPHA');
			else if (symbol >= K('Greek_alpha') && symbol <= K('Greek_omega') && symbol !== K('Greek_finalsmallsigma')) xupper -= K('Greek_alpha') - K('Greek_ALPHA');
			break;
	}
	return {lower: xlower, upper: xupper};
}

// gdkkeys.c gdk_keyval_to_lower
export function gdk_keyval_to_lower(keyval: number): number {
	return gdk_keyval_convert_case(keyval).lower;
}
