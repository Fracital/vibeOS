// GTK 3.24.53 gtk/gtkaccelgroup.c (f90db028): gtk_accelerator_parse and
// gtk_accelerator_name, the two functions GtkAccelMap uses to read and
// write accels.scm. Copyright (C) 1998, 2001 Tim Janik.
// SPDX-License-Identifier: LGPL-2.1-or-later.
// The Broadway GdkKeymap does not override get_modifier_mask, so
// gdk_keymap_real_get_modifier_mask (gdk/gdkkeys.c) decides the primary
// and default masks. When S1's acceleratorParse and acceleratorName land
// in src/vgtk/widgets/inputGrab.ts, they cover the same two functions.
import { gdk_keyval_from_name, gdk_keyval_name, gdk_keyval_to_lower, GDK_KEY_VoidSymbol } from '../gdk/gdkkeys';

export const GDK_SHIFT_MASK = 1 << 0;
export const GDK_LOCK_MASK = 1 << 1;
export const GDK_CONTROL_MASK = 1 << 2;
export const GDK_MOD1_MASK = 1 << 3;
export const GDK_MOD2_MASK = 1 << 4;
export const GDK_MOD3_MASK = 1 << 5;
export const GDK_MOD4_MASK = 1 << 6;
export const GDK_MOD5_MASK = 1 << 7;
export const GDK_SUPER_MASK = 1 << 26;
export const GDK_HYPER_MASK = 1 << 27;
export const GDK_META_MASK = 1 << 28;
export const GDK_RELEASE_MASK = 1 << 30;
export const GDK_MODIFIER_MASK = 0x5c001fff;

// gdk_keymap_real_get_modifier_mask, GDK_MODIFIER_INTENT_PRIMARY_ACCELERATOR.
export function _gtk_get_primary_accel_mod(): number {
	return GDK_CONTROL_MASK;
}

// gtk_accelerator_get_default_mod_mask with the Broadway display.
export function gtk_accelerator_get_default_mod_mask(): number {
	return GDK_SHIFT_MASK | GDK_CONTROL_MASK | GDK_MOD1_MASK | GDK_SUPER_MASK | GDK_HYPER_MASK | GDK_META_MASK;
}

const is = (s: string, i: number, word: string) => s.length - i >= word.length && s.slice(i, i + word.length).toLowerCase() === word;
const is_modx = (s: string, i: number) => s.length - i >= 6 && s.slice(i, i + 4).toLowerCase() === '<mod' && s[i + 4] >= '1' && s[i + 4] <= '5' && s[i + 5] === '>';
const isxdigit = (c: string | undefined) => c !== undefined && /^[0-9a-fA-F]$/.test(c);
const is_keycode = (s: string, i: number) => s[i] === '0' && s[i + 1] === 'x' && isxdigit(s[i + 2]) && isxdigit(s[i + 3]);

// gtk_accelerator_parse_with_keycode with accelerator_codes NULL. The
// string is the accelerator's bytes read as Latin-1, one char per byte.
export function gtk_accelerator_parse(accelerator: string): { key: number; mods: number } {
	let keyval = 0, mods = 0, error = false;
	let i = 0;
	const end = accelerator.indexOf('\0') < 0 ? accelerator.length : accelerator.indexOf('\0');
	accelerator = accelerator.slice(0, end);
	while (i < accelerator.length) {
		if (accelerator[i] === '<') {
			if (is(accelerator, i, '<release>')) { i += 9; mods |= GDK_RELEASE_MASK; }
			else if (is(accelerator, i, '<primary>')) { i += 9; mods |= _gtk_get_primary_accel_mod(); }
			else if (is(accelerator, i, '<control>')) { i += 9; mods |= GDK_CONTROL_MASK; }
			else if (is(accelerator, i, '<shift>')) { i += 7; mods |= GDK_SHIFT_MASK; }
			else if (is(accelerator, i, '<shft>')) { i += 6; mods |= GDK_SHIFT_MASK; }
			else if (is(accelerator, i, '<ctrl>')) { i += 6; mods |= GDK_CONTROL_MASK; }
			else if (is_modx(accelerator, i)) {
				mods |= [GDK_MOD1_MASK, GDK_MOD2_MASK, GDK_MOD3_MASK, GDK_MOD4_MASK, GDK_MOD5_MASK][accelerator.charCodeAt(i + 4) - 49];
				i += 6;
			}
			else if (is(accelerator, i, '<ctl>')) { i += 5; mods |= GDK_CONTROL_MASK; }
			else if (is(accelerator, i, '<alt>')) { i += 5; mods |= GDK_MOD1_MASK; }
			else if (is(accelerator, i, '<meta>')) { i += 6; mods |= GDK_META_MASK; }
			else if (is(accelerator, i, '<hyper>')) { i += 7; mods |= GDK_HYPER_MASK; }
			else if (is(accelerator, i, '<super>')) { i += 7; mods |= GDK_SUPER_MASK; }
			else {
				// Skips to the '>' and leaves it, so the next pass reads it
				// as the start of a key name, which no keyval has.
				while (i < accelerator.length && accelerator[i] !== '>') i++;
			}
		} else {
			if (accelerator.length - i >= 4 && is_keycode(accelerator, i)) {
				// A keycode with no place to store it is an error.
				error = true;
				break;
			}
			keyval = gdk_keyval_from_name(accelerator.slice(i));
			if (keyval === GDK_KEY_VoidSymbol) {
				error = true;
				break;
			}
			i = accelerator.length;
		}
	}
	if (error) keyval = mods = 0;
	return {key: gdk_keyval_to_lower(keyval), mods: mods >>> 0};
}

// gtk_accelerator_name
export function gtk_accelerator_name(accelerator_key: number, accelerator_mods: number): string {
	accelerator_mods &= GDK_MODIFIER_MASK;
	const keyval_name = gdk_keyval_name(gdk_keyval_to_lower(accelerator_key)) ?? '';
	let accelerator = '';
	if (accelerator_mods & GDK_RELEASE_MASK) accelerator += '<Release>';
	if (accelerator_mods & _gtk_get_primary_accel_mod()) {
		accelerator += '<Primary>';
		accelerator_mods &= ~_gtk_get_primary_accel_mod();
	}
	if (accelerator_mods & GDK_SHIFT_MASK) accelerator += '<Shift>';
	if (accelerator_mods & GDK_CONTROL_MASK) accelerator += '<Control>';
	if (accelerator_mods & GDK_MOD1_MASK) accelerator += '<Alt>';
	if (accelerator_mods & GDK_MOD2_MASK) accelerator += '<Mod2>';
	if (accelerator_mods & GDK_MOD3_MASK) accelerator += '<Mod3>';
	if (accelerator_mods & GDK_MOD4_MASK) accelerator += '<Mod4>';
	if (accelerator_mods & GDK_MOD5_MASK) accelerator += '<Mod5>';
	if (accelerator_mods & GDK_META_MASK) accelerator += '<Meta>';
	if (accelerator_mods & GDK_HYPER_MASK) accelerator += '<Hyper>';
	if (accelerator_mods & GDK_SUPER_MASK) accelerator += '<Super>';
	return accelerator + keyval_name;
}
