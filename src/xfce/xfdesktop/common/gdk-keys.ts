// GTK 3.24.53 gdk/gdkkeynames.c and gdk/gdkkeys.c, the keyval functions
// gtk_accelerator_parse, gtk_accelerator_name and GtkAccelGroup use.
// SPDX-License-Identifier: LGPL-2.1-or-later
// The wasm GTK links musl, so the keyval lookup repeats musl's bsearch over
// the table order (the table is not fully sorted, and the probe sequence
// decides what an out-of-order neighbour resolves to).
import { gdkKeysByKeyval } from './gdk-keynames.ts';

interface GdkKey {
	keyval: number;
	name: string;
}

const keysByKeyval: GdkKey[] = [];
const keysByName = new Map<string, number>();
{
	let keyval = 0;
	for (const item of gdkKeysByKeyval.split('|')) {
		const space = item.indexOf(' ');
		const delta = item.slice(0, space);
		keyval += delta === '' ? 1 : delta.startsWith('-') ? -parseInt(delta.slice(1), 16) : parseInt(delta, 16);
		const name = item.slice(space + 1);
		keysByKeyval.push({ keyval, name });
		// gdk_keys_by_name holds every name once.
		keysByName.set(name, keyval);
	}
}

export const GDK_KEY_VoidSymbol = 0xffffff;

// musl src/stdlib/bsearch.c with gdk_keys_keyval_compare.
function bsearchKeyval(keyval: number): number {
	let base = 0;
	let nel = keysByKeyval.length;
	while (nel > 0) {
		const attempt = base + Math.floor(nel / 2);
		const sign = keyval - keysByKeyval[attempt].keyval;
		if (sign < 0) {
			nel = Math.floor(nel / 2);
		} else if (sign > 0) {
			base = attempt + 1;
			nel -= Math.floor(nel / 2) + 1;
		} else {
			return attempt;
		}
	}
	return -1;
}

// gdkkeynames.c _gdk_keyval_name
export function gdkKeyvalName(keyval: number): string | null {
	keyval >>>= 0;
	// Check for directly encoded 24-bit UCS characters:
	if (((keyval & 0xff000000) >>> 0) === 0x01000000) {
		return 'U+' + (keyval & 0x00ffffff).toString(16).toUpperCase().padStart(4, '0');
	}
	let found = bsearchKeyval(keyval);
	if (found >= 0) {
		while (found > 0 && keysByKeyval[found - 1].keyval === keyval) found--;
		return keysByKeyval[found].name;
	} else if (keyval !== 0) {
		// g_sprintf("%#x")
		return '0x' + keyval.toString(16);
	}
	return null;
}

// gdkkeynames.c _gdk_keyval_from_name
export function gdkKeyvalFromName(keyvalName: string): number {
	if (keyvalName.startsWith('XF86')) keyvalName = keyvalName.slice(4);
	return keysByName.get(keyvalName) ?? GDK_KEY_VoidSymbol;
}

const k = (name: string): number => {
	const keyval = keysByName.get(name);
	if (keyval === undefined) throw Error('missing keysym ' + name);
	return keyval;
};

const K = {
	A: k('A'), Z: k('Z'), a: k('a'), z: k('z'),
	Agrave: k('Agrave'), Odiaeresis: k('Odiaeresis'), agrave: k('agrave'), odiaeresis: k('odiaeresis'),
	Ooblique: k('Ooblique'), Thorn: k('Thorn'), oslash: k('oslash'), thorn: k('thorn'),
	Aogonek: k('Aogonek'), aogonek: k('aogonek'), Lstroke: k('Lstroke'), Sacute: k('Sacute'),
	lstroke: k('lstroke'), sacute: k('sacute'), Scaron: k('Scaron'), Zacute: k('Zacute'),
	scaron: k('scaron'), zacute: k('zacute'), Zcaron: k('Zcaron'), Zabovedot: k('Zabovedot'),
	zcaron: k('zcaron'), zabovedot: k('zabovedot'), Racute: k('Racute'), Tcedilla: k('Tcedilla'),
	racute: k('racute'), tcedilla: k('tcedilla'),
	Hstroke: k('Hstroke'), Hcircumflex: k('Hcircumflex'), hstroke: k('hstroke'), hcircumflex: k('hcircumflex'),
	Gbreve: k('Gbreve'), Jcircumflex: k('Jcircumflex'), gbreve: k('gbreve'), jcircumflex: k('jcircumflex'),
	Cabovedot: k('Cabovedot'), Scircumflex: k('Scircumflex'), cabovedot: k('cabovedot'), scircumflex: k('scircumflex'),
	Rcedilla: k('Rcedilla'), Tslash: k('Tslash'), rcedilla: k('rcedilla'), tslash: k('tslash'),
	ENG: k('ENG'), eng: k('eng'), Amacron: k('Amacron'), Umacron: k('Umacron'), amacron: k('amacron'), umacron: k('umacron'),
	Serbian_DJE: k('Serbian_DJE'), Serbian_DZE: k('Serbian_DZE'), Serbian_dje: k('Serbian_dje'), Serbian_dze: k('Serbian_dze'),
	Cyrillic_YU: k('Cyrillic_YU'), Cyrillic_HARDSIGN: k('Cyrillic_HARDSIGN'), Cyrillic_yu: k('Cyrillic_yu'), Cyrillic_hardsign: k('Cyrillic_hardsign'),
	Greek_ALPHAaccent: k('Greek_ALPHAaccent'), Greek_OMEGAaccent: k('Greek_OMEGAaccent'),
	Greek_alphaaccent: k('Greek_alphaaccent'), Greek_omegaaccent: k('Greek_omegaaccent'),
	Greek_iotaaccentdieresis: k('Greek_iotaaccentdieresis'), Greek_upsilonaccentdieresis: k('Greek_upsilonaccentdieresis'),
	Greek_ALPHA: k('Greek_ALPHA'), Greek_OMEGA: k('Greek_OMEGA'), Greek_alpha: k('Greek_alpha'), Greek_omega: k('Greek_omega'),
	Greek_finalsmallsigma: k('Greek_finalsmallsigma'),
};

// gdkkeyuni.c gdk_unicode_to_keyval, without gdk_unicode_to_keysym_tab:
// characters outside Latin-1 keep their 0x01000000 encoding. Only key
// events carry such keyvals; no accelerator string parses to one.
function gdkUnicodeToKeyval(wc: number): number {
	if ((wc >= 0x0020 && wc <= 0x007e) || (wc >= 0x00a0 && wc <= 0x00ff)) return wc;
	return (wc | 0x01000000) >>> 0;
}

// gdkkeys.c gdk_keyval_convert_case
export function gdkKeyvalConvertCase(symbol: number): { lower: number; upper: number } {
	let xlower = symbol;
	let xupper = symbol;

	// Check for directly encoded 24-bit UCS characters:
	if (((symbol & 0xff000000) >>> 0) === 0x01000000) {
		const ch = String.fromCodePoint(symbol & 0x00ffffff);
		const lower = ch.toLowerCase();
		const upper = ch.toUpperCase();
		// g_unichar_tolower and g_unichar_toupper map one character to one.
		return {
			lower: gdkUnicodeToKeyval([...lower].length === 1 ? lower.codePointAt(0)! : symbol & 0x00ffffff),
			upper: gdkUnicodeToKeyval([...upper].length === 1 ? upper.codePointAt(0)! : symbol & 0x00ffffff),
		};
	}

	switch (symbol >>> 8) {
		case 0: // Latin 1
			if (symbol >= K.A && symbol <= K.Z) xlower += K.a - K.A;
			else if (symbol >= K.a && symbol <= K.z) xupper -= K.a - K.A;
			else if (symbol >= K.Agrave && symbol <= K.Odiaeresis) xlower += K.agrave - K.Agrave;
			else if (symbol >= K.agrave && symbol <= K.odiaeresis) xupper -= K.agrave - K.Agrave;
			else if (symbol >= K.Ooblique && symbol <= K.Thorn) xlower += K.oslash - K.Ooblique;
			else if (symbol >= K.oslash && symbol <= K.thorn) xupper -= K.oslash - K.Ooblique;
			break;

		case 1: // Latin 2
			if (symbol === K.Aogonek) xlower = K.aogonek;
			else if (symbol >= K.Lstroke && symbol <= K.Sacute) xlower += K.lstroke - K.Lstroke;
			else if (symbol >= K.Scaron && symbol <= K.Zacute) xlower += K.scaron - K.Scaron;
			else if (symbol >= K.Zcaron && symbol <= K.Zabovedot) xlower += K.zcaron - K.Zcaron;
			else if (symbol === K.aogonek) xupper = K.Aogonek;
			else if (symbol >= K.lstroke && symbol <= K.sacute) xupper -= K.lstroke - K.Lstroke;
			else if (symbol >= K.scaron && symbol <= K.zacute) xupper -= K.scaron - K.Scaron;
			else if (symbol >= K.zcaron && symbol <= K.zabovedot) xupper -= K.zcaron - K.Zcaron;
			else if (symbol >= K.Racute && symbol <= K.Tcedilla) xlower += K.racute - K.Racute;
			else if (symbol >= K.racute && symbol <= K.tcedilla) xupper -= K.racute - K.Racute;
			break;

		case 2: // Latin 3
			if (symbol >= K.Hstroke && symbol <= K.Hcircumflex) xlower += K.hstroke - K.Hstroke;
			else if (symbol >= K.Gbreve && symbol <= K.Jcircumflex) xlower += K.gbreve - K.Gbreve;
			else if (symbol >= K.hstroke && symbol <= K.hcircumflex) xupper -= K.hstroke - K.Hstroke;
			else if (symbol >= K.gbreve && symbol <= K.jcircumflex) xupper -= K.gbreve - K.Gbreve;
			else if (symbol >= K.Cabovedot && symbol <= K.Scircumflex) xlower += K.cabovedot - K.Cabovedot;
			else if (symbol >= K.cabovedot && symbol <= K.scircumflex) xupper -= K.cabovedot - K.Cabovedot;
			break;

		case 3: // Latin 4
			if (symbol >= K.Rcedilla && symbol <= K.Tslash) xlower += K.rcedilla - K.Rcedilla;
			else if (symbol >= K.rcedilla && symbol <= K.tslash) xupper -= K.rcedilla - K.Rcedilla;
			else if (symbol === K.ENG) xlower = K.eng;
			else if (symbol === K.eng) xupper = K.ENG;
			else if (symbol >= K.Amacron && symbol <= K.Umacron) xlower += K.amacron - K.Amacron;
			else if (symbol >= K.amacron && symbol <= K.umacron) xupper -= K.amacron - K.Amacron;
			break;

		case 6: // Cyrillic
			if (symbol >= K.Serbian_DJE && symbol <= K.Serbian_DZE) xlower -= K.Serbian_DJE - K.Serbian_dje;
			else if (symbol >= K.Serbian_dje && symbol <= K.Serbian_dze) xupper += K.Serbian_DJE - K.Serbian_dje;
			else if (symbol >= K.Cyrillic_YU && symbol <= K.Cyrillic_HARDSIGN) xlower -= K.Cyrillic_YU - K.Cyrillic_yu;
			else if (symbol >= K.Cyrillic_yu && symbol <= K.Cyrillic_hardsign) xupper += K.Cyrillic_YU - K.Cyrillic_yu;
			break;

		case 7: // Greek
			if (symbol >= K.Greek_ALPHAaccent && symbol <= K.Greek_OMEGAaccent) xlower += K.Greek_alphaaccent - K.Greek_ALPHAaccent;
			else if (symbol >= K.Greek_alphaaccent && symbol <= K.Greek_omegaaccent
				&& symbol !== K.Greek_iotaaccentdieresis && symbol !== K.Greek_upsilonaccentdieresis) xupper -= K.Greek_alphaaccent - K.Greek_ALPHAaccent;
			else if (symbol >= K.Greek_ALPHA && symbol <= K.Greek_OMEGA) xlower += K.Greek_alpha - K.Greek_ALPHA;
			else if (symbol >= K.Greek_alpha && symbol <= K.Greek_omega && symbol !== K.Greek_finalsmallsigma) xupper -= K.Greek_alpha - K.Greek_ALPHA;
			break;
	}

	return { lower: xlower, upper: xupper };
}

// gdkkeys.c gdk_keyval_to_upper
export function gdkKeyvalToUpper(keyval: number): number {
	return gdkKeyvalConvertCase(keyval).upper;
}

// gdkkeys.c gdk_keyval_to_lower
export function gdkKeyvalToLower(keyval: number): number {
	return gdkKeyvalConvertCase(keyval).lower;
}
