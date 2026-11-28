// GTK 3.24.53 gtk/gtkaccelmap.c (with
// wasm/xfce/patches/gtk-3.24.53-accel-map-save-one-write.patch),
// gtk/gtkaccelgroup.c, and libxfce4ui 4.21.9 libxfce4ui/xfce-gtk-extensions.c,
// the parts xfdesktop uses. SPDX-License-Identifier: LGPL-2.1-or-later
// Worker side. The view forwards key presses it does not consume; the
// application activates them on the accel groups attached to the desktop
// window, as GTK's toplevel key handling does before the focus widget.
// GQuarks are the strings themselves; GClosure is GtkAccelClosureRef.
import { GObject } from '../../../vgtk/object.ts';
import { gdkKeyvalFromName, gdkKeyvalName, gdkKeyvalToLower, GDK_KEY_VoidSymbol } from './gdk-keys.ts';
import { GStrHashTable } from './ghash.ts';

// GdkModifierType bits used by accelerators.
export const enum GdkModifierType {
	Shift = 1 << 0,
	Lock = 1 << 1,
	Control = 1 << 2,
	Mod1 = 1 << 3,
	Mod2 = 1 << 4,
	Mod3 = 1 << 5,
	Mod4 = 1 << 6,
	Mod5 = 1 << 7,
	Super = 1 << 26,
	Hyper = 1 << 27,
	Meta = 1 << 28,
	Release = 1 << 30,
}

// GDK_MODIFIER_MASK
export const GDK_MODIFIER_MASK = 0x5c001fff;

// gdk_keymap_real_get_modifier_mask (GDK_MODIFIER_INTENT_DEFAULT_MOD_MASK),
// what gtk_accelerator_get_default_mod_mask answers once a display is open.
export const GTK_DEFAULT_ACCEL_MOD_MASK = GdkModifierType.Shift | GdkModifierType.Control | GdkModifierType.Mod1
	| GdkModifierType.Super | GdkModifierType.Hyper | GdkModifierType.Meta;

export const enum GtkAccelFlags {
	Visible = 1 << 0,
	Locked = 1 << 1,
}

/**
 * GtkAccelKey. `accelKey`, `accelMods` and `accelFlags` are GTK's fields;
 * `key` (gdk_keyval_name of the keyval, '' for none) and `mods` stay for
 * callers written against the earlier keysym-name interface.
 */
export interface GtkAccelKey {
	accelKey: number;
	accelMods: number;
	accelFlags: number;
	key: string;
	mods: number;
}

function accelKey(keyval: number, mods: number, flags = 0): GtkAccelKey {
	return { accelKey: keyval, accelMods: mods, accelFlags: flags, key: gdkKeyvalName(keyval) ?? '', mods };
}

// gtkprivate.c _gtk_get_primary_accel_mod: the keymap's primary
// accelerator intent, Control on every backend but Quartz.
const primaryAccelMod = GdkModifierType.Control;

let defaultAccelModMask = 0;

// gtkaccelgroup.c gtk_accelerator_set_default_mod_mask
export function gtkAcceleratorSetDefaultModMask(defaultModMask: number): void {
	defaultAccelModMask = (defaultModMask & GDK_MODIFIER_MASK) | (GdkModifierType.Control | GdkModifierType.Shift | GdkModifierType.Mod1);
}

// gtkaccelgroup.c gtk_accelerator_get_default_mod_mask. The worker always
// has its display, so the keymap branch is the one taken.
export function gtkAcceleratorGetDefaultModMask(): number {
	if (!defaultAccelModMask) defaultAccelModMask = GTK_DEFAULT_ACCEL_MOD_MASK;
	return defaultAccelModMask;
}

const keyvalOf = (name: string) => gdkKeyvalFromName(name);
const invalidAcceleratorVals = [
	'Shift_L', 'Shift_R', 'Shift_Lock', 'Caps_Lock', 'ISO_Lock', 'Control_L', 'Control_R', 'Meta_L', 'Meta_R',
	'Alt_L', 'Alt_R', 'Super_L', 'Super_R', 'Hyper_L', 'Hyper_R', 'ISO_Level3_Shift', 'ISO_Next_Group',
	'ISO_Prev_Group', 'ISO_First_Group', 'ISO_Last_Group', 'Mode_switch', 'Num_Lock', 'Multi_key',
	'Scroll_Lock', 'Sys_Req', 'Tab', 'ISO_Left_Tab', 'KP_Tab', 'First_Virtual_Screen', 'Prev_Virtual_Screen',
	'Next_Virtual_Screen', 'Last_Virtual_Screen', 'Terminate_Server', 'AudibleBell_Enable',
].map(keyvalOf);
const invalidUnmodifiedVals = ['Up', 'Down', 'Left', 'Right', 'KP_Up', 'KP_Down', 'KP_Left', 'KP_Right'].map(keyvalOf);

// gtkaccelgroup.c gtk_accelerator_valid
export function gtkAcceleratorValid(keyval: number, modifiers: number): boolean {
	modifiers &= GDK_MODIFIER_MASK;
	if (keyval <= 0xff) return keyval >= 0x20;
	if (invalidAcceleratorVals.includes(keyval)) return false;
	if (!modifiers && invalidUnmodifiedVals.includes(keyval)) return false;
	return true;
}

// The is_release () ... is_primary () matchers: '<', the letters in either
// case, '>'.
function isModifierName(string: string, at: number, name: string): boolean {
	if (string[at] !== '<') return false;
	for (let i = 0; i < name.length; i++) {
		const ch = string[at + 1 + i];
		if (ch === undefined || ch.toLowerCase() !== name[i]) return false;
	}
	return string[at + 1 + name.length] === '>';
}

const isXdigit = (ch: string | undefined) => ch !== undefined && /^[0-9A-Fa-f]$/.test(ch);

// gtkaccelgroup.c gtk_accelerator_parse_with_keycode, without
// accelerator_codes, as gtk_accelerator_parse calls it: a keycode in the
// string is then a parse error.
function gtkAcceleratorParseKeyval(accelerator: string): { accelKey: number; accelMods: number } {
	let keyval = 0;
	let mods = 0;
	let error = false;
	let at = 0;
	let len = accelerator.length;
	out: while (len) {
		if (accelerator[at] === '<') {
			if (len >= 9 && isModifierName(accelerator, at, 'release')) {
				at += 9; len -= 9; mods |= GdkModifierType.Release;
			} else if (len >= 9 && isModifierName(accelerator, at, 'primary')) {
				at += 9; len -= 9; mods |= primaryAccelMod;
			} else if (len >= 9 && isModifierName(accelerator, at, 'control')) {
				at += 9; len -= 9; mods |= GdkModifierType.Control;
			} else if (len >= 7 && isModifierName(accelerator, at, 'shift')) {
				at += 7; len -= 7; mods |= GdkModifierType.Shift;
			} else if (len >= 6 && isModifierName(accelerator, at, 'shft')) {
				at += 6; len -= 6; mods |= GdkModifierType.Shift;
			} else if (len >= 6 && isModifierName(accelerator, at, 'ctrl')) {
				at += 6; len -= 6; mods |= GdkModifierType.Control;
			} else if (len >= 6 && accelerator[at] === '<' && /^[mM][oO][dD][1-5]>$/.test(accelerator.slice(at + 1, at + 6))) {
				const modVals = [GdkModifierType.Mod1, GdkModifierType.Mod2, GdkModifierType.Mod3, GdkModifierType.Mod4, GdkModifierType.Mod5];
				len -= 6;
				at += 4;
				mods |= modVals[accelerator.charCodeAt(at) - 0x31];
				at += 2;
			} else if (len >= 5 && isModifierName(accelerator, at, 'ctl')) {
				at += 5; len -= 5; mods |= GdkModifierType.Control;
			} else if (len >= 5 && isModifierName(accelerator, at, 'alt')) {
				at += 5; len -= 5; mods |= GdkModifierType.Mod1;
			} else if (len >= 6 && isModifierName(accelerator, at, 'meta')) {
				at += 6; len -= 6; mods |= GdkModifierType.Meta;
			} else if (len >= 7 && isModifierName(accelerator, at, 'hyper')) {
				at += 7; len -= 7; mods |= GdkModifierType.Hyper;
			} else if (len >= 7 && isModifierName(accelerator, at, 'super')) {
				at += 7; len -= 7; mods |= GdkModifierType.Super;
			} else {
				// An unknown <name> is skipped up to (not past) its '>',
				// which the next round then reads as a key name.
				let lastCh = accelerator[at];
				while (lastCh !== undefined && lastCh !== '>') {
					at += 1;
					len -= 1;
					lastCh = accelerator[at];
				}
			}
		} else {
			if (len >= 4 && accelerator[at] === '0' && accelerator[at + 1] === 'x' && isXdigit(accelerator[at + 2]) && isXdigit(accelerator[at + 3])) {
				// There was a keycode in the string, but we cannot store it.
				error = true;
				break out;
			}
			keyval = gdkKeyvalFromName(accelerator.slice(at));
			if (keyval === GDK_KEY_VoidSymbol) {
				error = true;
				break out;
			}
			at += len;
			len -= len;
		}
	}
	if (error) keyval = mods = 0;
	return { accelKey: gdkKeyvalToLower(keyval), accelMods: mods };
}

// gtkaccelgroup.c gtk_accelerator_parse
export function gtkAcceleratorParse(accelerator: string | null): GtkAccelKey {
	if (accelerator == null) {
		console.error('gtk_accelerator_parse_with_keycode: assertion \'accelerator != NULL\' failed');
		return accelKey(0, 0);
	}
	const parsed = gtkAcceleratorParseKeyval(accelerator);
	return accelKey(parsed.accelKey, parsed.accelMods);
}

// gtkaccelgroup.c gtk_accelerator_name. A key name is looked up with
// gdk_keyval_from_name first, for callers that pass names.
export function gtkAcceleratorName(acceleratorKey: number | string, acceleratorMods: number): string {
	const keyval = typeof acceleratorKey === 'string' ? (acceleratorKey ? gdkKeyvalFromName(acceleratorKey) : 0) : acceleratorKey;
	acceleratorMods &= GDK_MODIFIER_MASK;
	const keyvalName = gdkKeyvalName(gdkKeyvalToLower(keyval)) ?? '';
	let accelerator = '';
	if (acceleratorMods & GdkModifierType.Release) accelerator += '<Release>';
	if (acceleratorMods & primaryAccelMod) {
		accelerator += '<Primary>';
		// consume the default accel
		acceleratorMods &= ~primaryAccelMod;
	}
	if (acceleratorMods & GdkModifierType.Shift) accelerator += '<Shift>';
	if (acceleratorMods & GdkModifierType.Control) accelerator += '<Control>';
	if (acceleratorMods & GdkModifierType.Mod1) accelerator += '<Alt>';
	if (acceleratorMods & GdkModifierType.Mod2) accelerator += '<Mod2>';
	if (acceleratorMods & GdkModifierType.Mod3) accelerator += '<Mod3>';
	if (acceleratorMods & GdkModifierType.Mod4) accelerator += '<Mod4>';
	if (acceleratorMods & GdkModifierType.Mod5) accelerator += '<Mod5>';
	if (acceleratorMods & GdkModifierType.Meta) accelerator += '<Meta>';
	if (acceleratorMods & GdkModifierType.Hyper) accelerator += '<Hyper>';
	if (acceleratorMods & GdkModifierType.Super) accelerator += '<Super>';
	return accelerator + keyvalName;
}

const resolveKeyval = (key: number | string) => typeof key === 'string' ? (key ? gdkKeyvalFromName(key) : 0) : key;

// --- gtkaccelmap.c ---

interface AccelEntry {
	accelPath: string;
	accelKey: number;
	accelMods: number;
	stdAccelKey: number;
	stdAccelMods: number;
	changed: boolean;
	lockCount: number;
	/** GSList, newest first. */
	groups: GtkAccelGroup[];
}

let accelEntryHt = new GStrHashTable<AccelEntry>();
let accelFilters: RegExp[] = [];
let accelFilterPatterns: string[] = [];

const accelPathLookup = (accelPath: string | null) => accelPath ? accelEntryHt.lookup(accelPath) ?? null : null;

// gtkaccelmap.c _gtk_accel_path_is_valid
export function gtkAccelPathIsValid(accelPath: string | null): boolean {
	if (!accelPath || accelPath[0] !== '<' || accelPath[1] === '<' || accelPath[1] === '>' || !accelPath[1]) return false;
	const p = accelPath.indexOf('>');
	if (p < 0 || (p + 1 < accelPath.length && accelPath[p + 1] !== '/')) return false;
	return true;
}

function returnIfFail(ok: boolean, func: string, expr: string): boolean {
	if (!ok) console.error(func + ': assertion \'' + expr + '\' failed');
	return !ok;
}

// gtkaccelmap.c gtk_accel_map_add_entry
export function gtkAccelMapAddEntry(accelPath: string, accelKeyval: number, accelMods: number): void {
	if (returnIfFail(gtkAccelPathIsValid(accelPath), 'gtk_accel_map_add_entry', '_gtk_accel_path_is_valid (accel_path)')) return;

	if (!accelKeyval) accelMods = 0;
	else accelMods &= gtkAcceleratorGetDefaultModMask();

	let entry = accelPathLookup(accelPath);
	if (entry) {
		if (!entry.stdAccelKey && !entry.stdAccelMods && (accelKeyval || accelMods)) {
			entry.stdAccelKey = accelKeyval;
			entry.stdAccelMods = accelMods;
			if (!entry.changed) gtkAccelMapChangeEntry(entry.accelPath, accelKeyval, accelMods, true);
		}
	} else {
		entry = {
			accelPath, stdAccelKey: accelKeyval, stdAccelMods: accelMods, accelKey: accelKeyval, accelMods,
			changed: false, lockCount: 0, groups: [],
		};
		accelEntryHt.insert(accelPath, entry);
		doAccelMapChanged(entry);
	}
}

// gtkaccelmap.c gtk_accel_map_lookup_entry
export function gtkAccelMapLookupEntry(accelPath: string): GtkAccelKey | null {
	if (returnIfFail(gtkAccelPathIsValid(accelPath), 'gtk_accel_map_lookup_entry', '_gtk_accel_path_is_valid (accel_path)')) return null;
	const entry = accelPathLookup(accelPath);
	return entry ? accelKey(entry.accelKey, entry.accelMods, 0) : null;
}

// gtkaccelmap.c internal_change_entry. With simulate it answers whether
// the change is possible, otherwise whether it happened.
function internalChangeEntry(accelPath: string, accelKeyval: number, accelMods: number, replace: boolean, simulate: boolean): boolean {
	let entry = accelPathLookup(accelPath);

	// not much todo if there's no entry yet
	if (!entry) {
		if (!simulate) {
			gtkAccelMapAddEntry(accelPath, 0, 0);
			entry = accelPathLookup(accelPath)!;
			entry.accelKey = accelKeyval;
			entry.accelMods = accelMods;
			entry.changed = true;
			doAccelMapChanged(entry);
		}
		return true;
	}

	// if there's nothing to change, not much todo either
	if (entry.accelKey === accelKeyval && entry.accelMods === accelMods) {
		if (!simulate) entry.changed = true;
		return simulate;
	}

	if (entry.lockCount > 0) return false;

	// nobody's interested, easy going
	if (!entry.groups.length) {
		if (!simulate) {
			entry.accelKey = accelKeyval;
			entry.accelMods = accelMods;
			entry.changed = true;
			doAccelMapChanged(entry);
		}
		return true;
	}

	// 1) fetch all accel groups affected by this entry
	const entryQuark = entry.accelPath;
	const groupHm = new Set<GtkAccelGroup>(entry.groups);
	// 2) collect acceleratables affected
	const windowHm = new Set<object>();
	for (const group of [...groupHm]) for (const node of group.getAcceleratables()) windowHm.add(node);
	// 3) include all accel groups used by acceleratables
	const winList = [...windowHm];
	for (const object of winList) for (const group of gtkAccelGroupsFromObject(object)) groupHm.add(group);
	const groupList = [...groupHm];

	// 4) walk the acceleratables and figure whether they occupy accel_key&accel_mods
	let seenAccel = false;
	if (accelKeyval) {
		for (const object of winList) {
			// GTK_IS_WINDOW: windows answer _gtk_window_query_nonaccels.
			const window = object as Partial<GtkAcceleratable>;
			if (window.queryNonaccels?.(accelKeyval, accelMods)) {
				seenAccel = true;
				break;
			}
		}
	}
	let removable = !seenAccel;
	let canChange = true;
	const replaceList: string[] = [];

	// 5) walk all accel groups and search for locks
	if (removable) {
		step5: for (const group of groupList) {
			let agEntry = entry.accelKey ? group.query(entry.accelKey, entry.accelMods) : [];
			for (const item of agEntry) {
				if (item.accelPathQuark === entryQuark) {
					canChange = !(item.key.accelFlags & GtkAccelFlags.Locked);
					if (!canChange) break step5;
				}
			}
			agEntry = accelKeyval ? group.query(accelKeyval, accelMods) : [];
			for (const item of agEntry) {
				seenAccel = true;
				removable = !group.getIsLocked() && !(item.key.accelFlags & GtkAccelFlags.Locked);
				if (!removable) break step5;
				if (item.accelPathQuark) replaceList.unshift(item.accelPathQuark);
			}
		}
	}

	// 6) check whether we can remove existing accelerators
	if (removable && canChange) {
		for (const path of replaceList) {
			if (!internalChangeEntry(path, 0, 0, false, true)) {
				removable = false;
				break;
			}
		}
	}

	// 7) check conditions and proceed if possible
	const changeAccel = canChange && (!seenAccel || (removable && replace));

	if (changeAccel && !simulate) {
		// 8) remove existing accelerators
		for (const path of replaceList) internalChangeEntry(path, 0, 0, false, false);

		// 9) install new accelerator
		entry.accelKey = accelKeyval;
		entry.accelMods = accelMods;
		entry.changed = true;

		for (const group of groupList) group.reconnect(entry.accelPath);

		doAccelMapChanged(entry);
	}
	return changeAccel;
}

// gtkaccelmap.c gtk_accel_map_change_entry
export function gtkAccelMapChangeEntry(accelPath: string, accelKeyval: number, accelMods: number, replace: boolean): boolean {
	if (returnIfFail(gtkAccelPathIsValid(accelPath), 'gtk_accel_map_change_entry', '_gtk_accel_path_is_valid (accel_path)')) return false;
	return internalChangeEntry(accelPath, accelKeyval, accelKeyval ? accelMods : 0, replace, false);
}

// GScanner (glib/gscanner.c) with the configuration
// gtk_accel_map_load_scanner sets on g_scanner_new (NULL)'s template:
// skip " \t\r\n", single-line comments from ';' to '\n', multi-line
// comments, identifiers, quoted strings, numbers, other characters as
// their own token, case-insensitive symbols, symbol_2_token FALSE.
type ScannerToken =
	| { type: 'string'; value: Uint8Array }
	| { type: 'symbol'; value: (scanner: AccelMapScanner) => ScannerTokenType }
	| { type: 'char'; value: number }
	| { type: 'other' }
	| { type: 'error' }
	| { type: 'eof' };
type ScannerTokenType = 'string' | 'symbol' | 'none' | number;

class AccelMapScanner {
	private pos = 0;
	private peeked: ScannerToken | null = null;
	token: ScannerToken = { type: 'eof' };
	nextToken: ScannerToken = { type: 'eof' };

	constructor(private readonly text: Uint8Array, private readonly symbols: Map<string, (scanner: AccelMapScanner) => ScannerTokenType>) {}

	// g_scanner_get_char: a NUL byte ends the input
	private getChar(): number {
		if (this.pos >= this.text.length) return 0;
		const ch = this.text[this.pos++];
		if (ch === 0) this.pos = this.text.length;
		return ch;
	}

	private peekChar(): number {
		return this.pos < this.text.length ? this.text[this.pos] : 0;
	}

	private scan(): ScannerToken {
		for (;;) {
			const ch = this.getChar();
			if (ch === 0) return { type: 'eof' };
			if (ch === 0x20 || ch === 0x09 || ch === 0x0d || ch === 0x0a) continue;
			if (ch === 0x3b) {
				// skip_comment_single with cpair ";\n"
				let c;
				do c = this.getChar(); while (c !== 0x0a && c > 0);
				continue;
			}
			if (ch === 0x2f && this.peekChar() === 0x2a) {
				this.getChar();
				let c;
				let done = false;
				while ((c = this.getChar()) !== 0) {
					if (c === 0x2a && this.peekChar() === 0x2f) {
						this.getChar();
						done = true;
						break;
					}
				}
				if (!done) return { type: 'error' };
				continue;
			}
			if (ch === 0x22) return this.scanDqString();
			if (ch === 0x27) {
				const bytes: number[] = [];
				let c;
				while ((c = this.getChar()) !== 0) {
					if (c === 0x27) return { type: 'string', value: new Uint8Array(bytes) };
					bytes.push(c);
				}
				return { type: 'error' };
			}
			if ((ch >= 0x30 && ch <= 0x39) || (ch === 0x2e && this.peekChar() >= 0x30 && this.peekChar() <= 0x39)) {
				while (/[0-9A-Za-z.+]/.test(String.fromCharCode(this.peekChar())) && this.peekChar() !== 0) this.getChar();
				return { type: 'other' };
			}
			if ((ch >= 0x61 && ch <= 0x7a) || (ch >= 0x41 && ch <= 0x5a) || ch === 0x5f) {
				let name = String.fromCharCode(ch);
				for (;;) {
					const c = this.peekChar();
					if ((c >= 0x61 && c <= 0x7a) || (c >= 0x41 && c <= 0x5a) || c === 0x5f || (c >= 0x30 && c <= 0x39) || c >= 0xc0) {
						name += String.fromCharCode(this.getChar());
					} else break;
				}
				const symbol = this.symbols.get(name.toLowerCase());
				return symbol ? { type: 'symbol', value: symbol } : { type: 'other' };
			}
			return { type: 'char', value: ch };
		}
	}

	private scanDqString(): ScannerToken {
		const bytes: number[] = [];
		let ch;
		while ((ch = this.getChar()) !== 0) {
			if (ch === 0x22) return { type: 'string', value: new Uint8Array(bytes) };
			if (ch !== 0x5c) {
				bytes.push(ch);
				continue;
			}
			ch = this.getChar();
			switch (ch) {
				case 0: break;
				case 0x5c: bytes.push(0x5c); break;
				case 0x6e: bytes.push(0x0a); break;
				case 0x74: bytes.push(0x09); break;
				case 0x72: bytes.push(0x0d); break;
				case 0x62: bytes.push(0x08); break;
				case 0x66: bytes.push(0x0c); break;
				default:
					if (ch >= 0x30 && ch <= 0x37) {
						let i = ch - 0x30;
						let fchar = this.peekChar();
						if (fchar >= 0x30 && fchar <= 0x37) {
							i = i * 8 + this.getChar() - 0x30;
							fchar = this.peekChar();
							if (fchar >= 0x30 && fchar <= 0x37) i = i * 8 + this.getChar() - 0x30;
						}
						bytes.push(i & 0xff);
					} else {
						bytes.push(ch);
					}
			}
		}
		return { type: 'error' };
	}

	// g_scanner_get_next_token
	getNextToken(): ScannerToken {
		this.token = this.peeked ?? this.scan();
		this.peeked = null;
		return this.token;
	}

	// g_scanner_peek_next_token
	peekNextToken(): ScannerToken {
		this.peeked ??= this.scan();
		this.nextToken = this.peeked;
		return this.peeked;
	}

	eof(): boolean {
		return this.token.type === 'eof';
	}
}

const isChar = (token: ScannerToken, ch: string) => token.type === 'char' && token.value === ch.charCodeAt(0);
const decodeBytes = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

// gtkaccelmap.c accel_map_parse_accel_path
function accelMapParseAccelPath(scanner: AccelMapScanner): ScannerTokenType {
	// parse accel path
	scanner.getNextToken();
	if (scanner.token.type !== 'string') return 'string';

	// test if the next token is an accelerator
	scanner.peekNextToken();
	if (scanner.nextToken.type !== 'string') {
		// if not so, eat that token and error out
		scanner.getNextToken();
		return 'string';
	}

	// get the full accelerator specification
	const path = decodeBytes(scanner.token.value);
	scanner.getNextToken();
	const accel = decodeBytes((scanner.token as { value: Uint8Array }).value);

	// ensure the entry is present
	gtkAccelMapAddEntry(path, 0, 0);

	// and propagate it
	const parsed = gtkAcceleratorParseKeyval(accel);
	gtkAccelMapChangeEntry(path, parsed.accelKey, parsed.accelMods, true);

	// check correct statement end
	scanner.getNextToken();
	if (!isChar(scanner.token, ')')) return 0x29;
	return 'none';
}

// gtkaccelmap.c accel_map_parse_statement
function accelMapParseStatement(scanner: AccelMapScanner): void {
	let expectedToken: ScannerTokenType;
	scanner.getNextToken();
	if (scanner.token.type === 'symbol') {
		expectedToken = scanner.token.value(scanner);
	} else {
		expectedToken = 'symbol';
	}

	// skip rest of statement on errrors
	if (expectedToken !== 'none') {
		let level = 1;
		if (isChar(scanner.token, ')')) level--;
		if (isChar(scanner.token, '(')) level++;
		while (!scanner.eof() && level > 0) {
			scanner.getNextToken();
			if (isChar(scanner.token, '(')) level++;
			else if (isChar(scanner.token, ')')) level--;
		}
	}
}

// gtkaccelmap.c gtk_accel_map_load_scanner over gtk_accel_map_load_fd's
// input: the bytes of the file.
export function gtkAccelMapLoadScanner(contents: Uint8Array | string): void {
	const bytes = typeof contents === 'string' ? new TextEncoder().encode(contents) : contents;
	const scanner = new AccelMapScanner(bytes, new Map([['gtk_accel_path', accelMapParseAccelPath]]));
	// outer parsing loop
	scanner.peekNextToken();
	while (isChar(scanner.nextToken, '(')) {
		scanner.getNextToken();
		accelMapParseStatement(scanner);
		scanner.peekNextToken();
	}
}

/** The file operations gtk_accel_map_load and gtk_accel_map_save need. */
export interface GtkAccelMapFiles {
	readFile(path: string): Promise<Uint8Array>;
	writeFile(path: string, data: Uint8Array): Promise<void>;
}

// gtkaccelmap.c gtk_accel_map_load: a file that cannot be opened is
// ignored.
export async function gtkAccelMapLoad(fs: Pick<GtkAccelMapFiles, 'readFile'>, fileName: string): Promise<void> {
	let contents: Uint8Array;
	try {
		contents = await fs.readFile(fileName);
	} catch {
		return;
	}
	gtkAccelMapLoadScanner(contents);
}

// glib/gstrfuncs.c g_strescape with no exceptions, over UTF-8 bytes.
export function gStrescape(source: string): string {
	let out = '';
	for (const byte of new TextEncoder().encode(source)) {
		switch (byte) {
			case 0x08: out += '\\b'; break;
			case 0x0c: out += '\\f'; break;
			case 0x0a: out += '\\n'; break;
			case 0x0d: out += '\\r'; break;
			case 0x09: out += '\\t'; break;
			case 0x0b: out += '\\v'; break;
			case 0x5c: out += '\\\\'; break;
			case 0x22: out += '\\"'; break;
			default:
				if (byte < 0x20 || byte >= 0x7f) out += '\\' + byte.toString(8).padStart(3, '0');
				else out += String.fromCharCode(byte);
		}
	}
	return out;
}

// gtkaccelmap.c accel_map_print (patched: appends to the file's text)
export function gtkAccelMapPrint(text: string[], accelPath: string, accelKeyval: number, accelMods: number, changed: boolean): void {
	let line = '';
	if (!changed) line += '; ';
	line += '(gtk_accel_path "';
	line += gStrescape(accelPath);
	line += '" "';
	line += gStrescape(gtkAcceleratorName(accelKeyval, accelMods));
	line += '")\n';
	text.push(line);
}

// gtkaccelmap.c gtk_accel_map_save_fd (patched: one write of the whole
// text). Returns the text; prgname is g_get_prgname ().
export function gtkAccelMapSaveText(prgname: string | null): string {
	const text = ['; '];
	if (prgname) text.push(prgname);
	text.push(' GtkAccelMap rc-file         -*- scheme -*-\n');
	text.push('; this file is an automated accelerator map dump\n');
	text.push(';\n');
	gtkAccelMapForeach((path, key, mods, changed) => gtkAccelMapPrint(text, path, key, mods, changed));
	return text.join('');
}

// gtkaccelmap.c gtk_accel_map_save
export async function gtkAccelMapSave(fs: Pick<GtkAccelMapFiles, 'writeFile'>, fileName: string, prgname: string | null): Promise<void> {
	await fs.writeFile(fileName, new TextEncoder().encode(gtkAccelMapSaveText(prgname)));
}

export type GtkAccelMapForeach = (accelPath: string, accelKey: number, accelMods: number, changed: boolean) => void;

// g_hash_table_slist_values: g_slist_prepend over g_hash_table_foreach,
// so the list runs from the last bucket to the first.
function hashTableSlistValues(): AccelEntry[] {
	const entries: AccelEntry[] = [];
	accelEntryHt.foreach((_key, entry) => entries.unshift(entry));
	return entries;
}

// glib/gpattern.c g_pattern_match_string: '*' and '?' wildcards.
function patternRegExp(pattern: string): RegExp {
	return new RegExp('^' + [...pattern].map(ch => ch === '*' ? '[^]*' : ch === '?' ? '[^]' : ch.replace(/[\\^$+.()|{}[\]]/g, '\\$&')).join('') + '$', 'u');
}

// gtkaccelmap.c gtk_accel_map_foreach
export function gtkAccelMapForeach(foreachFunc: GtkAccelMapForeach): void {
	for (const entry of hashTableSlistValues()) {
		const changed = entry.accelKey !== entry.stdAccelKey || entry.accelMods !== entry.stdAccelMods;
		if (accelFilters.some(filter => filter.test(entry.accelPath))) continue;
		foreachFunc(entry.accelPath, entry.accelKey, entry.accelMods, changed);
	}
}

// gtkaccelmap.c gtk_accel_map_foreach_unfiltered
export function gtkAccelMapForeachUnfiltered(foreachFunc: GtkAccelMapForeach): void {
	for (const entry of hashTableSlistValues()) {
		const changed = entry.accelKey !== entry.stdAccelKey || entry.accelMods !== entry.stdAccelMods;
		foreachFunc(entry.accelPath, entry.accelKey, entry.accelMods, changed);
	}
}

// gtkaccelmap.c gtk_accel_map_add_filter
export function gtkAccelMapAddFilter(filterPattern: string): void {
	if (accelFilterPatterns.includes(filterPattern)) return;
	accelFilterPatterns.unshift(filterPattern);
	accelFilters.unshift(patternRegExp(filterPattern));
}

// gtkaccelmap.c _gtk_accel_map_add_group
function gtkAccelMapAddGroup(accelPath: string, accelGroup: GtkAccelGroup): void {
	if (returnIfFail(gtkAccelPathIsValid(accelPath), '_gtk_accel_map_add_group', '_gtk_accel_path_is_valid (accel_path)')) return;
	let entry = accelPathLookup(accelPath);
	if (!entry) {
		gtkAccelMapAddEntry(accelPath, 0, 0);
		entry = accelPathLookup(accelPath)!;
	}
	entry.groups.unshift(accelGroup);
}

// gtkaccelmap.c _gtk_accel_map_remove_group
function gtkAccelMapRemoveGroup(accelPath: string, accelGroup: GtkAccelGroup): void {
	const entry = accelPathLookup(accelPath);
	if (returnIfFail(entry != null, '_gtk_accel_map_remove_group', 'entry != NULL')) return;
	const index = entry!.groups.indexOf(accelGroup);
	if (returnIfFail(index >= 0, '_gtk_accel_map_remove_group', 'g_slist_find (entry->groups, accel_group)')) return;
	entry!.groups.splice(index, 1);
}

// gtkaccelmap.c gtk_accel_map_lock_path
export function gtkAccelMapLockPath(accelPath: string): void {
	if (returnIfFail(gtkAccelPathIsValid(accelPath), 'gtk_accel_map_lock_path', '_gtk_accel_path_is_valid (accel_path)')) return;
	let entry = accelPathLookup(accelPath);
	if (!entry) {
		gtkAccelMapAddEntry(accelPath, 0, 0);
		entry = accelPathLookup(accelPath)!;
	}
	entry.lockCount += 1;
}

// gtkaccelmap.c gtk_accel_map_unlock_path
export function gtkAccelMapUnlockPath(accelPath: string): void {
	if (returnIfFail(gtkAccelPathIsValid(accelPath), 'gtk_accel_map_unlock_path', '_gtk_accel_path_is_valid (accel_path)')) return;
	const entry = accelPathLookup(accelPath);
	if (returnIfFail(entry != null && entry.lockCount > 0, 'gtk_accel_map_unlock_path', 'entry != NULL && entry->lock_count > 0')) return;
	entry!.lockCount -= 1;
}

let accelMap: GtkAccelMap | undefined;

/**
 * gtk_accel_map_get (): one map per worker, as one per GTK process. The
 * object only carries the detailed `changed` signal (accel_path, accel_key,
 * accel_mods); the entries are module state, as in gtkaccelmap.c.
 */
export class GtkAccelMap extends GObject {
	// gtkaccelmap.c gtk_accel_map_get
	static get(): GtkAccelMap {
		accelMap ??= new GtkAccelMap();
		return accelMap;
	}

	/** Tests start from an empty map, as a new process would. */
	static reset(): void {
		accelMap?.dispose();
		accelMap = undefined;
		accelEntryHt = new GStrHashTable<AccelEntry>();
		accelFilters = [];
		accelFilterPatterns = [];
		defaultAccelModMask = 0;
	}

	addEntry(path: string, key: number | string, mods: number): void {
		gtkAccelMapAddEntry(path, resolveKeyval(key), mods);
	}

	lookupEntry(path: string): GtkAccelKey | null {
		return gtkAccelMapLookupEntry(path);
	}

	changeEntry(path: string, key: number | string, mods: number, replace = false): boolean {
		return gtkAccelMapChangeEntry(path, resolveKeyval(key), mods, replace);
	}

	/** gtk_accel_map_foreach, or gtk_accel_map_foreach_unfiltered; `key` is the keysym name. */
	foreach(callback: (path: string, key: string, mods: number, changed: boolean) => void, unfiltered = false): void {
		const each: GtkAccelMapForeach = (path, key, mods, changed) => callback(path, gdkKeyvalName(key) ?? '', mods, changed);
		if (unfiltered) gtkAccelMapForeachUnfiltered(each);
		else gtkAccelMapForeach(each);
	}
}

// gtkaccelmap.c do_accel_map_changed
function doAccelMapChanged(entry: AccelEntry): void {
	if (accelMap) accelMap.emit('changed::' + entry.accelPath, entry.accelPath, entry.accelKey, entry.accelMods);
}

// --- gtkaccelgroup.c ---

/** A GtkWindow as an accel group's acceleratable. */
export interface GtkAcceleratable {
	/** _gtk_window_query_nonaccels: the key is a mnemonic or the menu bar key. */
	queryNonaccels(accelKey: number, accelMods: number): boolean;
}

export type GtkAccelClosure = (data: unknown, acceleratable?: object, keyval?: number, modifier?: number) => unknown;

/** GClosure made by g_cclosure_new_swap (callback, data, NULL). */
export class GtkAccelClosureRef {
	isInvalid = false;
	constructor(readonly callback: GtkAccelClosure, readonly data: unknown) {}

	// g_closure_invoke with the accel-activate marshaller: the swapped
	// callback's return is the handler's gboolean. xfdesktop's action
	// callbacks return void, which the wasm build's function pointer cast
	// emulation turns into FALSE, so every match runs and the key goes on.
	invoke(acceleratable: object, keyval: number, modifier: number): boolean {
		return this.callback(this.data, acceleratable, keyval, modifier) === true;
	}
}

export interface GtkAccelGroupEntry {
	key: { accelKey: number; accelMods: number; accelFlags: number };
	closure: GtkAccelClosureRef;
	accelPathQuark: string | null;
}

const acceleratableGroups = new WeakMap<object, GtkAccelGroup[]>();

// gtkaccelgroup.c gtk_accel_groups_from_object
export function gtkAccelGroupsFromObject(object: object): readonly GtkAccelGroup[] {
	return acceleratableGroups.get(object) ?? [];
}

// gtkaccelgroup.c bsearch_compare_accels
function bsearchCompareAccels(a: { accelKey: number; accelMods: number }, b: { accelKey: number; accelMods: number }): number {
	if (a.accelKey === b.accelKey) return a.accelMods < b.accelMods ? -1 : a.accelMods > b.accelMods ? 1 : 0;
	return a.accelKey < b.accelKey ? -1 : 1;
}

/**
 * gtk_accel_group_new. Signals: `accel-changed::<accelerator name>`
 * (keyval, modifier, closure) and `notify::is-locked`.
 */
export class GtkAccelGroup extends GObject {
	private lockCount = 0;
	private readonly modifierMask = gtkAcceleratorGetDefaultModMask();
	private acceleratables: object[] = [];
	private privAccels: GtkAccelGroupEntry[] = [];
	// The accel-activate handlers in connection order: detail and closure.
	private activateHandlers: { quark: string; closure: GtkAccelClosureRef }[] = [];

	// gtkaccelgroup.c gtk_accel_group_init
	constructor() {
		super({ 'is-locked': false, 'modifier-mask': gtkAcceleratorGetDefaultModMask() });
		allGroups.add(new WeakRef(this));
	}

	// gtkaccelgroup.c gtk_accel_group_get_is_locked
	getIsLocked(): boolean {
		return this.lockCount > 0;
	}

	// gtkaccelgroup.c gtk_accel_group_get_modifier_mask
	getModifierMask(): number {
		return this.modifierMask;
	}

	// gtkaccelgroup.c _gtk_accel_group_attach (gtk_window_add_accel_group)
	attach(object: object): void {
		if (returnIfFail(!this.acceleratables.includes(object), '_gtk_accel_group_attach', 'g_slist_find (accel_group->priv->acceleratables, object) == NULL')) return;
		this.acceleratables.unshift(object);
		acceleratableGroups.set(object, [this, ...gtkAccelGroupsFromObject(object)]);
	}

	// gtkaccelgroup.c _gtk_accel_group_detach (gtk_window_remove_accel_group)
	detach(object: object): void {
		if (returnIfFail(this.acceleratables.includes(object), '_gtk_accel_group_detach', 'g_slist_find (accel_group->priv->acceleratables, object) != NULL')) return;
		this.acceleratables = this.acceleratables.filter(item => item !== object);
		const groups = gtkAccelGroupsFromObject(object).filter(group => group !== this);
		if (groups.length) acceleratableGroups.set(object, groups);
		else acceleratableGroups.delete(object);
	}

	// gtkaccelgroup.c _gtk_accel_group_get_accelerables
	getAcceleratables(): readonly object[] {
		return this.acceleratables;
	}

	// gtkaccelgroup.c gtk_accel_group_find
	find(findFunc: (key: GtkAccelGroupEntry['key'], closure: GtkAccelClosureRef) => boolean): GtkAccelGroupEntry['key'] | null {
		for (const entry of this.privAccels) if (findFunc(entry.key, entry.closure)) return entry.key;
		return null;
	}

	// gtkaccelgroup.c gtk_accel_group_lock
	lock(): void {
		this.lockCount += 1;
		if (this.lockCount === 1) this.setProperty('is-locked', true);
	}

	// gtkaccelgroup.c gtk_accel_group_unlock
	unlock(): void {
		if (returnIfFail(this.lockCount > 0, 'gtk_accel_group_unlock', 'accel_group->priv->lock_count > 0')) return;
		this.lockCount -= 1;
		if (this.lockCount < 1) this.setProperty('is-locked', false);
	}

	// gtkaccelgroup.c quick_accel_add
	private quickAccelAdd(accelKeyval: number, accelMods: number, accelFlags: number, closure: GtkAccelClosureRef, pathQuark: string | null): void {
		// find position
		const key = { accelKey: accelKeyval, accelMods };
		let pos = 0;
		for (; pos < this.privAccels.length; pos++) if (bsearchCompareAccels(key, this.privAccels[pos].key) < 0) break;

		// insert at position
		this.privAccels.splice(pos, 0, { key: { accelKey: accelKeyval, accelMods, accelFlags }, closure, accelPathQuark: pathQuark });

		// get accel path notification
		if (pathQuark) gtkAccelMapAddGroup(pathQuark, this);

		// connect and notify changed
		if (accelKeyval) {
			const accelName = gtkAcceleratorName(accelKeyval, accelMods);
			// setup handler
			this.activateHandlers.push({ quark: accelName, closure });
			// and notify
			this.emit('accel-changed::' + accelName, accelKeyval, accelMods, closure);
		}
	}

	// gtkaccelgroup.c quick_accel_remove
	private quickAccelRemove(pos: number): void {
		const entry = this.privAccels[pos];
		const accelKeyval = entry.key.accelKey;
		const accelMods = entry.key.accelMods;
		const closure = entry.closure;
		let accelQuark: string | null = null;

		// quark for notification
		if (accelKeyval) accelQuark = gtkAcceleratorName(accelKeyval, accelMods);

		// disconnect
		if (accelQuark) this.activateHandlers = this.activateHandlers.filter(handler => !(handler.quark === accelQuark && handler.closure === closure));
		// clean up accel path notification
		if (entry.accelPathQuark) gtkAccelMapRemoveGroup(entry.accelPathQuark, this);

		// physically remove
		this.privAccels.splice(pos, 1);

		// and notify
		if (accelQuark) this.emit('accel-changed::' + accelQuark, accelKeyval, accelMods, closure);
	}

	// gtkaccelgroup.c quick_accel_find
	private quickAccelFind(accelKeyval: number, accelMods: number): GtkAccelGroupEntry[] {
		return this.privAccels.filter(entry => entry.key.accelKey === accelKeyval && entry.key.accelMods === accelMods);
	}

	// gtkaccelgroup.c gtk_accel_group_connect (GObject.connect keeps the
	// signal meaning)
	connectAccel(accelKeyval: number, accelMods: number, accelFlags: number, closure: GtkAccelClosureRef): void {
		if (returnIfFail(accelKeyval > 0, 'gtk_accel_group_connect', 'accel_key > 0')) return;
		if (returnIfFail(gtkAccelGroupFromAccelClosure(closure) == null, 'gtk_accel_group_connect', 'gtk_accel_group_from_accel_closure (closure) == NULL')) return;
		if (!closure.isInvalid) this.quickAccelAdd(gdkKeyvalToLower(accelKeyval), accelMods, accelFlags, closure, null);
	}

	/**
	 * gtk_accel_group_connect_by_path. A callback and data instead of a
	 * closure make the g_cclosure_new_swap closure here.
	 */
	connectByPath(accelPath: string, closure: GtkAccelClosureRef | GtkAccelClosure, data?: unknown): void {
		const ref = closure instanceof GtkAccelClosureRef ? closure : new GtkAccelClosureRef(closure, data);
		if (returnIfFail(gtkAccelPathIsValid(accelPath), 'gtk_accel_group_connect_by_path', '_gtk_accel_path_is_valid (accel_path)')) return;
		if (ref.isInvalid) return;
		let accelKeyval = 0;
		let accelMods = 0;
		const key = gtkAccelMapLookupEntry(accelPath);
		if (key) {
			accelKeyval = gdkKeyvalToLower(key.accelKey);
			accelMods = key.accelMods;
		}
		this.quickAccelAdd(accelKeyval, accelMods, GtkAccelFlags.Visible, ref, accelPath);
	}

	// gtkaccelgroup.c gtk_accel_group_disconnect. A NULL closure matches no
	// entry, whatever the documentation says.
	disconnectAccel(closure: GtkAccelClosureRef | null): boolean {
		for (let i = 0; i < this.privAccels.length; i++) {
			if (this.privAccels[i].closure === closure) {
				this.quickAccelRemove(i);
				return true;
			}
		}
		return false;
	}

	/** Removes one connection made from this callback (and data, if given). */
	disconnectClosure(closure: GtkAccelClosure, data?: unknown): boolean {
		const entry = this.privAccels.find(item => item.closure.callback === closure && (data === undefined || item.closure.data === data));
		return entry ? this.disconnectAccel(entry.closure) : false;
	}

	// gtkaccelgroup.c gtk_accel_group_disconnect_key
	disconnectKey(accelKeyval: number, accelMods: number): boolean {
		accelKeyval = gdkKeyvalToLower(accelKeyval);
		const clist = this.quickAccelFind(accelKeyval, accelMods).map(entry => entry.closure);
		let removedOne = false;
		for (const closure of clist) removedOne = this.disconnectAccel(closure) || removedOne;
		return removedOne;
	}

	// gtkaccelgroup.c _gtk_accel_group_reconnect
	reconnect(accelPathQuark: string): void {
		const clist: GtkAccelClosureRef[] = [];
		for (const entry of this.privAccels) if (entry.accelPathQuark === accelPathQuark) clist.unshift(entry.closure);
		for (const closure of clist) {
			this.disconnectAccel(closure);
			this.connectByPath(accelPathQuark, closure);
		}
	}

	// gtkaccelgroup.c gtk_accel_group_query
	query(accelKeyval: number, accelMods: number): GtkAccelGroupEntry[] {
		return this.quickAccelFind(gdkKeyvalToLower(accelKeyval), accelMods);
	}

	/** gtk_accel_group_from_accel_closure, answered for one group. */
	hasClosure(closure: GtkAccelClosureRef): boolean {
		return this.privAccels.some(entry => entry.closure === closure);
	}

	/**
	 * gtk_accel_group_activate: emits accel-activate with the accelerator
	 * name as detail; the handled accumulator stops at the first TRUE.
	 * Called with a key (name or keyval) and modifiers alone, it computes
	 * that detail as gtk_accel_groups_activate does.
	 */
	activate(accelQuarkOrKey: string | number, accelMods: number, acceleratable: object = this, accelKeyval?: number): boolean {
		let accelQuark: string;
		if (accelKeyval === undefined) {
			accelKeyval = resolveKeyval(accelQuarkOrKey);
			if (!gtkAcceleratorValid(accelKeyval, accelMods)) return false;
			accelQuark = gtkAcceleratorName(accelKeyval, accelMods & gtkAcceleratorGetDefaultModMask());
		} else {
			accelQuark = String(accelQuarkOrKey);
		}
		for (const handler of [...this.activateHandlers]) {
			if (handler.quark !== accelQuark || !this.activateHandlers.includes(handler)) continue;
			if (handler.closure.invoke(acceleratable, accelKeyval, accelMods)) return true;
		}
		return false;
	}

	// gtkaccelgroup.c gtk_accel_group_finalize: the path notifications go.
	override dispose(): void {
		for (const entry of this.privAccels) if (entry.accelPathQuark) gtkAccelMapRemoveGroup(entry.accelPathQuark, this);
		this.privAccels = [];
		this.activateHandlers = [];
		super.dispose();
	}
}

const allGroups = new Set<WeakRef<GtkAccelGroup>>();

// gtkaccelgroup.c gtk_accel_group_from_accel_closure. GTK finds the group
// through the closure's invalidate notifier; here each closure remembers
// nothing, so the groups that hold it are asked.
export function gtkAccelGroupFromAccelClosure(closure: GtkAccelClosureRef): GtkAccelGroup | null {
	for (const ref of allGroups) {
		const group = ref.deref();
		if (!group) {
			allGroups.delete(ref);
			continue;
		}
		if (group.hasClosure(closure)) return group;
	}
	return null;
}

// gtkaccelgroup.c gtk_accel_group_new
export function gtkAccelGroupNew(): GtkAccelGroup {
	return new GtkAccelGroup();
}

// gtkaccelgroup.c gtk_accel_groups_activate
export function gtkAccelGroupsActivate(object: object, accelKeyval: number | string, accelMods: number): boolean {
	const keyval = resolveKeyval(accelKeyval);
	if (gtkAcceleratorValid(keyval, accelMods)) {
		const accelQuark = gtkAcceleratorName(keyval, accelMods & gtkAcceleratorGetDefaultModMask());
		for (const group of gtkAccelGroupsFromObject(object)) {
			if (group.activate(accelQuark, accelMods, object, keyval)) return true;
		}
	}
	return false;
}

// --- libxfce4ui xfce-gtk-extensions.c ---

export const enum XfceGtkMenuItemType {
	MenuItem,
	ImageMenuItem,
	CheckMenuItem,
	RadioMenuItem,
}

/** libxfce4ui XfceGtkActionEntry. */
export interface XfceGtkActionEntry {
	id: number;
	accelPath: string;
	defaultAccelerator: string;
	menuItemType: XfceGtkMenuItemType;
	menuItemLabelText: string | null;
	menuItemTooltipText: string | null;
	menuItemIconName: string | null;
	callback: GtkAccelClosure | null;
}

/** g_dgettext (NULL, msgid); the guest runs in C.UTF-8, which returns the msgid. */
export let gettext: (msgid: string) => string = msgid => msgid;
export function setGettext(translate: (msgid: string) => string): void {
	gettext = translate;
}

// xfce-gtk-extensions.c xfce_gtk_translate_action_entries
export function xfceGtkTranslateActionEntries(actionEntries: XfceGtkActionEntry[]): void {
	for (const entry of actionEntries) {
		if (entry.menuItemLabelText != null) entry.menuItemLabelText = gettext(entry.menuItemLabelText);
		if (entry.menuItemTooltipText != null) entry.menuItemTooltipText = gettext(entry.menuItemTooltipText);
	}
}

// xfce-gtk-extensions.c xfce_gtk_accel_map_add_entries
export function xfceGtkAccelMapAddEntries(actionEntries: readonly XfceGtkActionEntry[]): void {
	for (const entry of actionEntries) {
		if (entry.accelPath == null || entry.accelPath === '') continue;
		// If the accel path was not loaded to the acel_map via file, we add the default key for it to the accel_map
		if (!gtkAccelMapLookupEntry(entry.accelPath)) {
			const key = gtkAcceleratorParseKeyval(entry.defaultAccelerator);
			gtkAccelMapAddEntry(entry.accelPath, key.accelKey, key.accelMods);
		}
	}
}

// xfce-gtk-extensions.c xfce_gtk_accel_group_connect_action_entries
export function xfceGtkAccelGroupConnectActionEntries(accelGroup: GtkAccelGroup, actionEntries: readonly XfceGtkActionEntry[], callbackData: unknown): void {
	for (const entry of actionEntries) {
		if (entry.accelPath == null || entry.accelPath === '') continue;
		if (entry.callback != null) {
			const closure = new GtkAccelClosureRef(entry.callback, callbackData);
			accelGroup.connectByPath(entry.accelPath, closure);
		}
	}
}

// xfce-gtk-extensions.c xfce_gtk_accel_group_disconnect_action_entries:
// by key, so every closure on the entry's current accelerator goes,
// whoever connected it.
export function xfceGtkAccelGroupDisconnectActionEntries(accelGroup: GtkAccelGroup, actionEntries: readonly XfceGtkActionEntry[]): void {
	for (const entry of actionEntries) {
		if (entry.accelPath == null || entry.accelPath === '') continue;
		if (entry.callback != null) {
			const key = gtkAccelMapLookupEntry(entry.accelPath);
			if (key) accelGroup.disconnectKey(key.accelKey, key.accelMods);
		}
	}
}

// xfce-gtk-extensions.c xfce_gtk_get_action_entry_by_id
export function xfceGtkGetActionEntryById(actionEntries: readonly XfceGtkActionEntry[], id: number): XfceGtkActionEntry | null {
	for (const entry of actionEntries) if (entry.id === id) return entry;
	console.warn('There is no action with the id \'' + id + '\'.');
	return null;
}
