// GLib 2.86.0, glib/guniprop.c (g_utf8_casefold, g_unichar_tolower,
// g_unichar_toupper, g_unichar_type) and the casefold_table of
// glib/gunichartables.h (Unicode 16.0.0), as GTK's case-insensitive text
// search and GRegex replacement case changes use them.
// Copyright (C) 1999 Tom Tromey, Copyright (C) 2000 Red Hat, Inc.
// SPDX-License-Identifier: LGPL-2.1-or-later
// The per-character type and simple case mappings come from the JS engine's
// Unicode tables instead of GLib's generated tables; the engine's Unicode
// version can differ from GLib's 16.0.0 for newly assigned characters.

// casefold_table: characters whose case folding is not g_unichar_tolower
const CASEFOLD_TABLE:readonly [number,string][]=[
	[0x00b5,'\u{3bc}'],[0x00df,'\u{73}\u{73}'],[0x0130,'\u{69}\u{307}'],[0x0149,'\u{2bc}\u{6e}'],[0x017f,'\u{73}'],
	[0x01f0,'\u{6a}\u{30c}'],[0x0345,'\u{3b9}'],[0x0390,'\u{3b9}\u{308}\u{301}'],[0x03b0,'\u{3c5}\u{308}\u{301}'],
	[0x03c2,'\u{3c3}'],[0x03d0,'\u{3b2}'],[0x03d1,'\u{3b8}'],[0x03d5,'\u{3c6}'],[0x03d6,'\u{3c0}'],
	[0x03f0,'\u{3ba}'],[0x03f1,'\u{3c1}'],[0x03f5,'\u{3b5}'],[0x0587,'\u{565}\u{582}'],[0x13f8,'\u{13f0}'],
	[0x13f9,'\u{13f1}'],[0x13fa,'\u{13f2}'],[0x13fb,'\u{13f3}'],[0x13fc,'\u{13f4}'],[0x13fd,'\u{13f5}'],
	[0x1c80,'\u{432}'],[0x1c81,'\u{434}'],[0x1c82,'\u{43e}'],[0x1c83,'\u{441}'],[0x1c84,'\u{442}'],
	[0x1c85,'\u{442}'],[0x1c86,'\u{44a}'],[0x1c87,'\u{463}'],[0x1c88,'\u{a64b}'],[0x1e96,'\u{68}\u{331}'],
	[0x1e97,'\u{74}\u{308}'],[0x1e98,'\u{77}\u{30a}'],[0x1e99,'\u{79}\u{30a}'],[0x1e9a,'\u{61}\u{2be}'],
	[0x1e9b,'\u{1e61}'],[0x1e9e,'\u{73}\u{73}'],[0x1f50,'\u{3c5}\u{313}'],[0x1f52,'\u{3c5}\u{313}\u{300}'],
	[0x1f54,'\u{3c5}\u{313}\u{301}'],[0x1f56,'\u{3c5}\u{313}\u{342}'],[0x1f80,'\u{1f00}\u{3b9}'],
	[0x1f81,'\u{1f01}\u{3b9}'],[0x1f82,'\u{1f02}\u{3b9}'],[0x1f83,'\u{1f03}\u{3b9}'],[0x1f84,'\u{1f04}\u{3b9}'],
	[0x1f85,'\u{1f05}\u{3b9}'],[0x1f86,'\u{1f06}\u{3b9}'],[0x1f87,'\u{1f07}\u{3b9}'],[0x1f88,'\u{1f00}\u{3b9}'],
	[0x1f89,'\u{1f01}\u{3b9}'],[0x1f8a,'\u{1f02}\u{3b9}'],[0x1f8b,'\u{1f03}\u{3b9}'],[0x1f8c,'\u{1f04}\u{3b9}'],
	[0x1f8d,'\u{1f05}\u{3b9}'],[0x1f8e,'\u{1f06}\u{3b9}'],[0x1f8f,'\u{1f07}\u{3b9}'],[0x1f90,'\u{1f20}\u{3b9}'],
	[0x1f91,'\u{1f21}\u{3b9}'],[0x1f92,'\u{1f22}\u{3b9}'],[0x1f93,'\u{1f23}\u{3b9}'],[0x1f94,'\u{1f24}\u{3b9}'],
	[0x1f95,'\u{1f25}\u{3b9}'],[0x1f96,'\u{1f26}\u{3b9}'],[0x1f97,'\u{1f27}\u{3b9}'],[0x1f98,'\u{1f20}\u{3b9}'],
	[0x1f99,'\u{1f21}\u{3b9}'],[0x1f9a,'\u{1f22}\u{3b9}'],[0x1f9b,'\u{1f23}\u{3b9}'],[0x1f9c,'\u{1f24}\u{3b9}'],
	[0x1f9d,'\u{1f25}\u{3b9}'],[0x1f9e,'\u{1f26}\u{3b9}'],[0x1f9f,'\u{1f27}\u{3b9}'],[0x1fa0,'\u{1f60}\u{3b9}'],
	[0x1fa1,'\u{1f61}\u{3b9}'],[0x1fa2,'\u{1f62}\u{3b9}'],[0x1fa3,'\u{1f63}\u{3b9}'],[0x1fa4,'\u{1f64}\u{3b9}'],
	[0x1fa5,'\u{1f65}\u{3b9}'],[0x1fa6,'\u{1f66}\u{3b9}'],[0x1fa7,'\u{1f67}\u{3b9}'],[0x1fa8,'\u{1f60}\u{3b9}'],
	[0x1fa9,'\u{1f61}\u{3b9}'],[0x1faa,'\u{1f62}\u{3b9}'],[0x1fab,'\u{1f63}\u{3b9}'],[0x1fac,'\u{1f64}\u{3b9}'],
	[0x1fad,'\u{1f65}\u{3b9}'],[0x1fae,'\u{1f66}\u{3b9}'],[0x1faf,'\u{1f67}\u{3b9}'],[0x1fb2,'\u{1f70}\u{3b9}'],
	[0x1fb3,'\u{3b1}\u{3b9}'],[0x1fb4,'\u{3ac}\u{3b9}'],[0x1fb6,'\u{3b1}\u{342}'],[0x1fb7,'\u{3b1}\u{342}\u{3b9}'],
	[0x1fbc,'\u{3b1}\u{3b9}'],[0x1fbe,'\u{3b9}'],[0x1fc2,'\u{1f74}\u{3b9}'],[0x1fc3,'\u{3b7}\u{3b9}'],
	[0x1fc4,'\u{3ae}\u{3b9}'],[0x1fc6,'\u{3b7}\u{342}'],[0x1fc7,'\u{3b7}\u{342}\u{3b9}'],[0x1fcc,'\u{3b7}\u{3b9}'],
	[0x1fd2,'\u{3b9}\u{308}\u{300}'],[0x1fd3,'\u{3b9}\u{308}\u{301}'],[0x1fd6,'\u{3b9}\u{342}'],
	[0x1fd7,'\u{3b9}\u{308}\u{342}'],[0x1fe2,'\u{3c5}\u{308}\u{300}'],[0x1fe3,'\u{3c5}\u{308}\u{301}'],
	[0x1fe4,'\u{3c1}\u{313}'],[0x1fe6,'\u{3c5}\u{342}'],[0x1fe7,'\u{3c5}\u{308}\u{342}'],
	[0x1ff2,'\u{1f7c}\u{3b9}'],[0x1ff3,'\u{3c9}\u{3b9}'],[0x1ff4,'\u{3ce}\u{3b9}'],[0x1ff6,'\u{3c9}\u{342}'],
	[0x1ff7,'\u{3c9}\u{342}\u{3b9}'],[0x1ffc,'\u{3c9}\u{3b9}'],[0x2160,'\u{2170}'],[0x2161,'\u{2171}'],
	[0x2162,'\u{2172}'],[0x2163,'\u{2173}'],[0x2164,'\u{2174}'],[0x2165,'\u{2175}'],[0x2166,'\u{2176}'],
	[0x2167,'\u{2177}'],[0x2168,'\u{2178}'],[0x2169,'\u{2179}'],[0x216a,'\u{217a}'],[0x216b,'\u{217b}'],
	[0x216c,'\u{217c}'],[0x216d,'\u{217d}'],[0x216e,'\u{217e}'],[0x216f,'\u{217f}'],[0x24b6,'\u{24d0}'],
	[0x24b7,'\u{24d1}'],[0x24b8,'\u{24d2}'],[0x24b9,'\u{24d3}'],[0x24ba,'\u{24d4}'],[0x24bb,'\u{24d5}'],
	[0x24bc,'\u{24d6}'],[0x24bd,'\u{24d7}'],[0x24be,'\u{24d8}'],[0x24bf,'\u{24d9}'],[0x24c0,'\u{24da}'],
	[0x24c1,'\u{24db}'],[0x24c2,'\u{24dc}'],[0x24c3,'\u{24dd}'],[0x24c4,'\u{24de}'],[0x24c5,'\u{24df}'],
	[0x24c6,'\u{24e0}'],[0x24c7,'\u{24e1}'],[0x24c8,'\u{24e2}'],[0x24c9,'\u{24e3}'],[0x24ca,'\u{24e4}'],
	[0x24cb,'\u{24e5}'],[0x24cc,'\u{24e6}'],[0x24cd,'\u{24e7}'],[0x24ce,'\u{24e8}'],[0x24cf,'\u{24e9}'],
	[0xab70,'\u{13a0}'],[0xab71,'\u{13a1}'],[0xab72,'\u{13a2}'],[0xab73,'\u{13a3}'],[0xab74,'\u{13a4}'],
	[0xab75,'\u{13a5}'],[0xab76,'\u{13a6}'],[0xab77,'\u{13a7}'],[0xab78,'\u{13a8}'],[0xab79,'\u{13a9}'],
	[0xab7a,'\u{13aa}'],[0xab7b,'\u{13ab}'],[0xab7c,'\u{13ac}'],[0xab7d,'\u{13ad}'],[0xab7e,'\u{13ae}'],
	[0xab7f,'\u{13af}'],[0xab80,'\u{13b0}'],[0xab81,'\u{13b1}'],[0xab82,'\u{13b2}'],[0xab83,'\u{13b3}'],
	[0xab84,'\u{13b4}'],[0xab85,'\u{13b5}'],[0xab86,'\u{13b6}'],[0xab87,'\u{13b7}'],[0xab88,'\u{13b8}'],
	[0xab89,'\u{13b9}'],[0xab8a,'\u{13ba}'],[0xab8b,'\u{13bb}'],[0xab8c,'\u{13bc}'],[0xab8d,'\u{13bd}'],
	[0xab8e,'\u{13be}'],[0xab8f,'\u{13bf}'],[0xab90,'\u{13c0}'],[0xab91,'\u{13c1}'],[0xab92,'\u{13c2}'],
	[0xab93,'\u{13c3}'],[0xab94,'\u{13c4}'],[0xab95,'\u{13c5}'],[0xab96,'\u{13c6}'],[0xab97,'\u{13c7}'],
	[0xab98,'\u{13c8}'],[0xab99,'\u{13c9}'],[0xab9a,'\u{13ca}'],[0xab9b,'\u{13cb}'],[0xab9c,'\u{13cc}'],
	[0xab9d,'\u{13cd}'],[0xab9e,'\u{13ce}'],[0xab9f,'\u{13cf}'],[0xaba0,'\u{13d0}'],[0xaba1,'\u{13d1}'],
	[0xaba2,'\u{13d2}'],[0xaba3,'\u{13d3}'],[0xaba4,'\u{13d4}'],[0xaba5,'\u{13d5}'],[0xaba6,'\u{13d6}'],
	[0xaba7,'\u{13d7}'],[0xaba8,'\u{13d8}'],[0xaba9,'\u{13d9}'],[0xabaa,'\u{13da}'],[0xabab,'\u{13db}'],
	[0xabac,'\u{13dc}'],[0xabad,'\u{13dd}'],[0xabae,'\u{13de}'],[0xabaf,'\u{13df}'],[0xabb0,'\u{13e0}'],
	[0xabb1,'\u{13e1}'],[0xabb2,'\u{13e2}'],[0xabb3,'\u{13e3}'],[0xabb4,'\u{13e4}'],[0xabb5,'\u{13e5}'],
	[0xabb6,'\u{13e6}'],[0xabb7,'\u{13e7}'],[0xabb8,'\u{13e8}'],[0xabb9,'\u{13e9}'],[0xabba,'\u{13ea}'],
	[0xabbb,'\u{13eb}'],[0xabbc,'\u{13ec}'],[0xabbd,'\u{13ed}'],[0xabbe,'\u{13ee}'],[0xabbf,'\u{13ef}'],
	[0xfb00,'\u{66}\u{66}'],[0xfb01,'\u{66}\u{69}'],[0xfb02,'\u{66}\u{6c}'],[0xfb03,'\u{66}\u{66}\u{69}'],
	[0xfb04,'\u{66}\u{66}\u{6c}'],[0xfb05,'\u{73}\u{74}'],[0xfb06,'\u{73}\u{74}'],[0xfb13,'\u{574}\u{576}'],
	[0xfb14,'\u{574}\u{565}'],[0xfb15,'\u{574}\u{56b}'],[0xfb16,'\u{57e}\u{576}'],[0xfb17,'\u{574}\u{56d}'],
];
const casefold=new Map<number,string>(CASEFOLD_TABLE);
const upperOrTitle=/^[\p{Lu}\p{Lt}]$/u;
const lowerOrTitle=/^[\p{Ll}\p{Lt}]$/u;
const mark=/^[\p{Mn}\p{Mc}\p{Me}]$/u;

// g_unichar_tolower: only uppercase and titlecase letters change, to the
// first character of a special casing (U+0130 lowercases to two characters)
export function gUnicharTolower(c:number):number{
	const s=String.fromCodePoint(c);
	if(!upperOrTitle.test(s))return c;
	return s.toLowerCase().codePointAt(0)??c;
}
// g_unichar_toupper: lowercase and titlecase letters, first character of
// a special casing such as U+00DF
export function gUnicharToupper(c:number):number{
	const s=String.fromCodePoint(c);
	if(!lowerOrTitle.test(s))return c;
	return s.toUpperCase().codePointAt(0)??c;
}
// g_utf8_casefold
export function gUtf8Casefold(text:string):string{
	let result='';
	for(const ch of text){
		const c=ch.codePointAt(0)!;
		result+=casefold.get(c)??String.fromCodePoint(gUnicharTolower(c));
	}
	return result;
}
// g_utf8_normalize (G_NORMALIZE_NFD)
export function gUtf8NormalizeNfd(text:string):string{return text.normalize('NFD');}
// g_unichar_type is G_UNICODE_SPACING_MARK, ENCLOSING_MARK or NON_SPACING_MARK
export function gUnicharIsMark(ch:string):boolean{return mark.test(ch);}
// the casefolded, decomposed form GTK compares in caseless searches
export function caselessNormalize(text:string):string{return gUtf8NormalizeNfd(gUtf8Casefold(text));}
