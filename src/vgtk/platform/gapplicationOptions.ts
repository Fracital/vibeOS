// GLib 2.86.0 e33be08, gio/gapplication.c (command line option handling:
// g_application_pack_option_entries, g_application_parse_command_line,
// add_packed_option, g_application_add_main_option_entries,
// g_application_add_main_option, g_application_add_option_group and the start
// of g_application_real_local_command_line), with the GHashTable layout of
// glib/ghash.c and the GVariantDict of glib/gvariant.c that decide the order
// of the packed a{sv} options dictionary.
// gapplication.c: Copyright (C) 2010 Codethink Limited
// ghash.c: Copyright (C) 1995-1997 Peter Mattis, Spencer Kimball and Josh MacDonald
// gvariant.c: Copyright (C) 2007, 2008 Ryan Lortie, Copyright (C) 2010 Codethink Limited
// SPDX-License-Identifier: LGPL-2.1-or-later
//
// This library is free software; you can redistribute it and/or
// modify it under the terms of the GNU Lesser General Public
// License as published by the Free Software Foundation; either
// version 2.1 of the License, or (at your option) any later version.
//
// This library is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU
// Lesser General Public License for more details.
//
// You should have received a copy of the GNU Lesser General Public License
// along with this library; if not, see <http://www.gnu.org/licenses/>.
//
// Locale: C.UTF-8 only, see goption.ts. Values use the vibeOS D-Bus shape of
// wasm/xfce/dbus-wasm/dbus-wire.mjs: a{sv} is an array of [key, {signature,
// value}], 'b' boolean, 'i' and 'd' number, 'x' bigint, 's' string, 'as'
// string[], 'ay' number[] and 'aay' number[][]; bytestrings end with the NUL
// byte that g_variant_new_bytestring() stores. Registration, D-Bus activation,
// handle-local-options and the command-line signal are the caller's.
import {
	G_OPTION_ARG_DOUBLE, G_OPTION_ARG_FILENAME, G_OPTION_ARG_FILENAME_ARRAY, G_OPTION_ARG_INT, G_OPTION_ARG_INT64,
	G_OPTION_ARG_NONE, G_OPTION_ARG_STRING, G_OPTION_ARG_STRING_ARRAY, GOptionExit, g_option_context_add_group,
	g_option_context_free, g_option_context_new, g_option_context_parse_strv, g_option_context_set_description,
	g_option_context_set_help_enabled, g_option_context_set_ignore_unknown_options, g_option_context_set_main_group,
	g_option_context_set_runtime, g_option_context_set_summary, g_option_group_add_entries, g_option_group_new,
	g_option_group_set_translation_domain, g_option_runtime_new, g_option_string_to_bytes, g_path_get_basename,
} from './goption';
import type { GError, GOptionBox, GOptionEntry, GOptionGroup, GOptionRuntime } from './goption';

// GApplicationFlags
export const G_APPLICATION_FLAGS_NONE = 0;
export const G_APPLICATION_DEFAULT_FLAGS = 0;
export const G_APPLICATION_IS_SERVICE = 1 << 0;
export const G_APPLICATION_IS_LAUNCHER = 1 << 1;
export const G_APPLICATION_HANDLES_OPEN = 1 << 2;
export const G_APPLICATION_HANDLES_COMMAND_LINE = 1 << 3;
export const G_APPLICATION_SEND_ENVIRONMENT = 1 << 4;
export const G_APPLICATION_NON_UNIQUE = 1 << 5;
export const G_APPLICATION_CAN_OVERRIDE_APP_ID = 1 << 6;
export const G_APPLICATION_ALLOW_REPLACEMENT = 1 << 7;
export const G_APPLICATION_REPLACE = 1 << 8;

export interface DBusVariant {
	signature: string;
	value: unknown;
}

export type DBusAsv = [string, DBusVariant][];

// glib/ghash.c, string keys (g_str_hash, g_str_equal) only

const HASH_TABLE_MIN_SHIFT = 3;
const UNUSED_HASH_VALUE = 0;
const TOMBSTONE_HASH_VALUE = 1;

const primeMod = [1, 2, 3, 7, 13, 31, 61, 127, 251, 509, 1021, 2039, 4093, 8191, 16381, 32749, 65521, 131071,
	262139, 524287, 1048573, 2097143, 4194301, 8388593, 16777213, 33554393, 67108859, 134217689, 268435399,
	536870909, 1073741789, 2147483647];

function HASH_IS_REAL(h: number): boolean {
	return h >= 2;
}

// g_str_hash: djb2 over signed chars
export function g_str_hash(key: string): number {
	let h = 5381;
	for (const b of g_option_string_to_bytes(key)) h = (Math.imul(h, 33) + (b >= 128 ? b - 256 : b)) >>> 0;
	return h;
}

export class GStrHashTable<V> {
	size = 0;
	mod = 0;
	mask = 0;
	nnodes = 0;
	noccupied = 0;
	hashes: number[] = [];
	keys: (string | null)[] = [];
	values: (V | null)[] = [];

	constructor() {
		this.setShift(HASH_TABLE_MIN_SHIFT);
		this.hashes = new Array(this.size).fill(UNUSED_HASH_VALUE);
		this.keys = new Array(this.size).fill(null);
		this.values = new Array(this.size).fill(null);
	}

	// g_hash_table_set_shift
	private setShift(shift: number): void {
		this.size = 1 << shift;
		this.mod = primeMod[shift];
		this.mask = this.size - 1;
	}

	// g_hash_table_set_shift_from_size and g_hash_table_find_closest_shift
	private setShiftFromSize(size: number): void {
		let shift = 0;
		for (let n = size; n; n >>= 1) shift++;
		this.setShift(Math.max(shift, HASH_TABLE_MIN_SHIFT));
	}

	// g_hash_table_hash_to_index
	private hashToIndex(hash: number): number {
		return (Math.imul(hash, 11) >>> 0) % this.mod;
	}

	// g_hash_table_lookup_node
	private lookupNode(key: string): { index: number, hash: number } {
		let hashValue = g_str_hash(key);
		if (!HASH_IS_REAL(hashValue)) hashValue = 2;
		let firstTombstone = 0;
		let haveTombstone = false;
		let step = 0;

		let nodeIndex = this.hashToIndex(hashValue);
		let nodeHash = this.hashes[nodeIndex];

		while (nodeHash !== UNUSED_HASH_VALUE) {
			if (nodeHash === hashValue) {
				if (this.keys[nodeIndex] === key) return { index: nodeIndex, hash: hashValue };
			} else if (nodeHash === TOMBSTONE_HASH_VALUE && !haveTombstone) {
				firstTombstone = nodeIndex;
				haveTombstone = true;
			}

			step++;
			nodeIndex += step;
			nodeIndex &= this.mask;
			nodeHash = this.hashes[nodeIndex];
		}

		if (haveTombstone) return { index: firstTombstone, hash: hashValue };

		return { index: nodeIndex, hash: hashValue };
	}

	// g_hash_table_resize with resize_map
	private resize(): void {
		const oldSize = this.size;

		this.setShiftFromSize(Math.trunc(this.nnodes * 1.333));

		let reallocated: boolean[];
		if (this.size > oldSize) {
			for (let i = oldSize; i < this.size; i++) {
				this.hashes[i] = UNUSED_HASH_VALUE;
				this.keys[i] = null;
				this.values[i] = null;
			}
			reallocated = new Array(this.size).fill(false);
		} else {
			reallocated = new Array(oldSize).fill(false);
		}

		for (let i = 0; i < oldSize; i++) {
			let nodeHash = this.hashes[i];

			if (!HASH_IS_REAL(nodeHash)) {
				// clear tombstones
				this.hashes[i] = UNUSED_HASH_VALUE;
				continue;
			}

			// skip entries relocated through eviction
			if (reallocated[i]) continue;

			this.hashes[i] = UNUSED_HASH_VALUE;
			let key = this.keys[i];
			let value = this.values[i];
			this.keys[i] = null;
			this.values[i] = null;

			for (;;) {
				let step = 0;
				let hashVal = this.hashToIndex(nodeHash);

				while (reallocated[hashVal]) {
					step++;
					hashVal += step;
					hashVal &= this.mask;
				}

				reallocated[hashVal] = true;

				const replacedHash = this.hashes[hashVal];
				this.hashes[hashVal] = nodeHash;
				if (!HASH_IS_REAL(replacedHash)) {
					this.keys[hashVal] = key;
					this.values[hashVal] = value;
					break;
				}

				nodeHash = replacedHash;
				const evictedKey = this.keys[hashVal];
				const evictedValue = this.values[hashVal];
				this.keys[hashVal] = key;
				this.values[hashVal] = value;
				key = evictedKey;
				value = evictedValue;
			}
		}

		if (this.size < oldSize) {
			this.hashes.length = this.size;
			this.keys.length = this.size;
			this.values.length = this.size;
		}

		this.noccupied = this.nnodes;
	}

	// g_hash_table_maybe_resize
	private maybeResize(): void {
		const noccupied = this.noccupied;
		const size = this.size;

		if ((size > this.nnodes * 4 && size > 1 << HASH_TABLE_MIN_SHIFT) ||
			(size <= noccupied + Math.floor(noccupied / 16))) this.resize();
	}

	// g_hash_table_insert: an existing key keeps its slot and its old key
	insert(key: string, value: V): boolean {
		const node = this.lookupNode(key);
		const oldHash = this.hashes[node.index];
		const alreadyExists = HASH_IS_REAL(oldHash);

		if (!alreadyExists) {
			this.hashes[node.index] = node.hash;
			this.keys[node.index] = key;
		}
		this.values[node.index] = value;

		if (!alreadyExists) {
			this.nnodes++;

			if (oldHash === UNUSED_HASH_VALUE) {
				// we replaced an empty node, and not a tombstone
				this.noccupied++;
				this.maybeResize();
			}
		}

		return !alreadyExists;
	}

	// g_hash_table_remove
	remove(key: string): boolean {
		const node = this.lookupNode(key);

		if (!HASH_IS_REAL(this.hashes[node.index])) return false;

		// g_hash_table_remove_node: erect tombstone
		this.hashes[node.index] = TOMBSTONE_HASH_VALUE;
		this.keys[node.index] = null;
		this.values[node.index] = null;
		this.nnodes--;

		this.maybeResize();

		return true;
	}

	// g_hash_table_lookup
	lookup(key: string): V | null {
		const node = this.lookupNode(key);
		return HASH_IS_REAL(this.hashes[node.index]) ? this.values[node.index] : null;
	}

	contains(key: string): boolean {
		return HASH_IS_REAL(this.hashes[this.lookupNode(key).index]);
	}

	// g_hash_table_iter_next order
	entries(): [string, V][] {
		const out: [string, V][] = [];
		for (let i = 0; i < this.size; i++) {
			if (HASH_IS_REAL(this.hashes[i])) out.push([this.keys[i] as string, this.values[i] as V]);
		}
		return out;
	}
}

// GVariantDict (glib/gvariant.c) over GStrHashTable
export class GVariantDict {
	values = new GStrHashTable<DBusVariant>();

	// g_variant_dict_new, from_asv inserted in its own order
	constructor(fromAsv: DBusAsv | null = null) {
		if (fromAsv) for (const [key, value] of fromAsv) this.values.insert(key, value);
	}

	insertValue(key: string, value: DBusVariant): void {
		this.values.insert(key, value);
	}

	lookupValue(key: string, signature: string | null = null): DBusVariant | null {
		const value = this.values.lookup(key);
		if (value && signature != null && value.signature !== signature) return null;
		return value;
	}

	contains(key: string): boolean {
		return this.values.contains(key);
	}

	remove(key: string): boolean {
		return this.values.remove(key);
	}

	// g_variant_dict_end, without clearing the dict
	end(): DBusAsv {
		return this.values.entries().map(([key, value]) => [key, value]);
	}
}

function bytestring(s: string): number[] {
	const bytes = g_option_string_to_bytes(s);
	bytes.push(0);
	return bytes;
}

// the GApplication fields that command line handling reads and writes
export interface GApplicationOptions {
	applicationId: string | null;
	flags: number;
	version: string | null;
	parameterString: string | null;
	summary: string | null;
	description: string | null;
	mainOptions: GOptionGroup | null;
	// GSList, newest first
	optionGroups: GOptionGroup[];
	packedOptions: GStrHashTable<GOptionEntry> | null;
	optionsParsed: boolean;
}

export function g_application_options_new(applicationId: string | null, flags: number): GApplicationOptions {
	return {
		applicationId,
		flags,
		version: null,
		parameterString: null,
		summary: null,
		description: null,
		mainOptions: null,
		optionGroups: [],
		packedOptions: null,
		optionsParsed: false,
	};
}

export function g_application_set_version(application: GApplicationOptions, version: string | null): void {
	application.version = version;
}

export function g_application_set_option_context_parameter_string(application: GApplicationOptions, parameterString: string | null): void {
	application.parameterString = parameterString;
}

export function g_application_set_option_context_summary(application: GApplicationOptions, summary: string | null): void {
	application.summary = summary;
}

export function g_application_set_option_context_description(application: GApplicationOptions, description: string | null): void {
	application.description = description;
}

// g_application_id_is_valid
export function g_application_id_is_valid(applicationId: string): boolean {
	if (applicationId.length > 255 || !/^[\x00-\x7f]*$/.test(applicationId)) return false;
	const elements = applicationId.split('.');
	if (elements.length < 2) return false;
	return elements.every(e => /^[A-Za-z_-][A-Za-z0-9_-]*$/.test(e));
}

// g_application_set_application_id, without the registered-instance check
export function g_application_set_application_id(application: GApplicationOptions, applicationId: string | null, runtime: GOptionRuntime): void {
	if (applicationId != null && !g_application_id_is_valid(applicationId)) {
		runtime.warning('g_application_set_application_id: assertion \'application_id == NULL || g_application_id_is_valid (application_id)\' failed');
		return;
	}
	application.applicationId = applicationId;
}

// g_application_pack_option_entries
function g_application_pack_option_entries(application: GApplicationOptions, dict: GVariantDict): void {
	for (const [, entry] of (application.packedOptions as GStrHashTable<GOptionEntry>).entries()) {
		const data = (entry.argData as GOptionBox).value;
		let value: DBusVariant | null = null;

		switch (entry.arg) {
		case G_OPTION_ARG_NONE:
			if (data !== 2) value = { signature: 'b', value: !!data };
			break;

		case G_OPTION_ARG_STRING:
			if (data != null) value = { signature: 's', value: data };
			break;

		case G_OPTION_ARG_INT:
			if (data) value = { signature: 'i', value: data };
			break;

		case G_OPTION_ARG_FILENAME:
			if (data != null) value = { signature: 'ay', value: bytestring(data as string) };
			break;

		case G_OPTION_ARG_STRING_ARRAY:
			if (data != null) value = { signature: 'as', value: (data as string[]).slice() };
			break;

		case G_OPTION_ARG_FILENAME_ARRAY:
			if (data != null) value = { signature: 'aay', value: (data as string[]).map(bytestring) };
			break;

		case G_OPTION_ARG_DOUBLE:
			if (data !== 0) value = { signature: 'd', value: data };
			break;

		case G_OPTION_ARG_INT64:
			if (data !== 0n) value = { signature: 'x', value: data };
			break;

		default:
			throw Error('g_assert_not_reached: GOptionArg ' + entry.arg);
		}

		if (value) dict.insertValue(entry.longName, value);
	}
}

export interface GApplicationParseResult {
	// GApplication's exit status when parsing ends the run (--help, an error,
	// --version); null when it continues with handle-local-options
	exitStatus: number | null;
	error: GError | null;
	printVersion: boolean;
	// the a{sv} options dict, and the dict itself for handle-local-options
	options: DBusAsv | null;
	dict: GVariantDict | null;
	// argv after option removal, argv[0] included
	arguments: string[];
	runtime: GOptionRuntime;
}

// g_application_parse_command_line
function g_application_parse_command_line(application: GApplicationOptions, args: GOptionBox<string[] | null>,
	printVersion: GOptionBox<boolean>, error: { value: GError | null }, runtime: GOptionRuntime): GVariantDict | null {
	const becomeService: GOptionBox<boolean> = { value: false };
	const appId: GOptionBox<string | null> = { value: null };
	const replace: GOptionBox<boolean> = { value: false };
	const version: GOptionBox<boolean> = { value: false };
	let dict: GVariantDict | null = null;

	// due to the memory management of GOptionGroup we can only parse
	// options once
	if (application.optionsParsed) {
		runtime.warning('g_application_parse_command_line: assertion \'!application->priv->options_parsed\' failed');
		return null;
	}

	const context = g_option_context_new(application.parameterString);
	g_option_context_set_runtime(context, runtime);
	g_option_context_set_summary(context, application.summary);
	g_option_context_set_description(context, application.description);

	const gapplicationGroup = g_option_group_new('gapplication', 'GApplication Options:', 'Show GApplication options', null, null);
	g_option_group_set_translation_domain(gapplicationGroup, 'glib20');
	g_option_context_add_group(context, gapplicationGroup);

	// if the application has not registered local options and it has
	// G_APPLICATION_HANDLES_COMMAND_LINE then we have to assume that their
	// primary instance commandline handler may want to deal with the
	// arguments, and with --help (GLib #737869)
	if (application.mainOptions == null && (application.flags & G_APPLICATION_HANDLES_COMMAND_LINE)) {
		g_option_context_set_ignore_unknown_options(context, true);
		g_option_context_set_help_enabled(context, false);
	}

	// add the main option group, if it exists
	if (application.mainOptions) {
		// this consumes the main_options
		g_option_context_set_main_group(context, application.mainOptions);
		application.mainOptions = null;
	}

	// add any other option groups if they exist
	while (application.optionGroups.length > 0) {
		g_option_context_add_group(context, application.optionGroups.shift() as GOptionGroup);
	}

	// in the case that we are not explicitly marked as a service or a
	// launcher then we want to add the "--gapplication-service" option
	if ((application.flags & (G_APPLICATION_IS_SERVICE | G_APPLICATION_IS_LAUNCHER)) === 0) {
		g_option_group_add_entries(gapplicationGroup, [
			{ longName: 'gapplication-service', shortName: '', flags: 0, arg: G_OPTION_ARG_NONE, argData: becomeService,
				description: 'Enter GApplication service mode (use from D-Bus service files)', argDescription: null },
		], runtime);
	}

	// allow overriding the ID if the application allows it
	if (application.flags & G_APPLICATION_CAN_OVERRIDE_APP_ID) {
		g_option_group_add_entries(gapplicationGroup, [
			{ longName: 'gapplication-app-id', shortName: '', flags: 0, arg: G_OPTION_ARG_STRING, argData: appId,
				description: 'Override the application\u2019s ID', argDescription: null },
		], runtime);
	}

	if (application.version) {
		g_option_group_add_entries(gapplicationGroup, [
			{ longName: 'version', shortName: '', flags: 0, arg: G_OPTION_ARG_NONE, argData: version,
				description: 'Print the application version', argDescription: null },
		], runtime);
	}

	// allow replacing if the application allows it
	if (application.flags & G_APPLICATION_ALLOW_REPLACEMENT) {
		g_option_group_add_entries(gapplicationGroup, [
			{ longName: 'gapplication-replace', shortName: '', flags: 0, arg: G_OPTION_ARG_NONE, argData: replace,
				description: 'Replace the running instance', argDescription: null },
		], runtime);
	}

	out: {
		// now we parse...
		if (!g_option_context_parse_strv(context, args, error)) break out;

		printVersion.value = version.value;

		// check for --gapplication-service
		if (becomeService.value) application.flags |= G_APPLICATION_IS_SERVICE;

		// check for --gapplication-app-id
		if (appId.value) g_application_set_application_id(application, appId.value, runtime);

		// check for --gapplication-replace
		if (replace.value) application.flags |= G_APPLICATION_REPLACE;

		dict = new GVariantDict(null);
		if (application.packedOptions) {
			g_application_pack_option_entries(application, dict);
			application.packedOptions = null;
		}
	}

	// make sure we don't run again
	application.optionsParsed = true;

	g_option_context_free(context);

	return dict;
}

// add_packed_option
function add_packed_option(application: GApplicationOptions, entry: GOptionEntry, runtime: GOptionRuntime): void {
	switch (entry.arg) {
	case G_OPTION_ARG_NONE:
		entry.argData = { value: 2 };
		break;

	case G_OPTION_ARG_INT:
		entry.argData = { value: 0 };
		break;

	case G_OPTION_ARG_STRING:
	case G_OPTION_ARG_FILENAME:
	case G_OPTION_ARG_STRING_ARRAY:
	case G_OPTION_ARG_FILENAME_ARRAY:
		entry.argData = { value: null };
		break;

	case G_OPTION_ARG_INT64:
		entry.argData = { value: 0n };
		break;

	case G_OPTION_ARG_DOUBLE:
		entry.argData = { value: 0 };
		break;

	default:
		runtime.warning('add_packed_option: code should not be reached');
		return;
	}

	if (!application.packedOptions) application.packedOptions = new GStrHashTable<GOptionEntry>();

	application.packedOptions.insert(entry.longName, { ...entry });
}

// g_application_add_main_option_entries
export function g_application_add_main_option_entries(application: GApplicationOptions, entries: readonly GOptionEntry[],
	runtime: GOptionRuntime = g_option_runtime_new()): void {
	if (!application.mainOptions) {
		application.mainOptions = g_option_group_new(null, null, null, null, null);
		g_option_group_set_translation_domain(application.mainOptions, null);
	}

	for (const source of entries) {
		const myEntry = { ...source };

		if (!myEntry.argData) add_packed_option(application, myEntry, runtime);

		g_option_group_add_entries(application.mainOptions, [myEntry], runtime);
	}
}

// g_application_add_main_option
export function g_application_add_main_option(application: GApplicationOptions, longName: string, shortName: string,
	flags: number, arg: number, description: string, argDescription: string | null): void {
	g_application_add_main_option_entries(application, [
		{ longName, shortName, flags, arg, argData: null, description, argDescription },
	]);
}

// g_application_add_option_group
export function g_application_add_option_group(application: GApplicationOptions, group: GOptionGroup): void {
	application.optionGroups.unshift(group);
}

// g_application_run sets prgname from argv[0], then
// g_application_real_local_command_line parses and handles errors and
// --version before handle-local-options
export function parseCommandLine(application: GApplicationOptions, argv: readonly string[],
	runtime: GOptionRuntime = g_option_runtime_new()): GApplicationParseResult {
	if (runtime.prgname == null && argv.length > 0) runtime.prgname = g_path_get_basename(argv[0]);

	const args: GOptionBox<string[] | null> = { value: argv.slice() };
	const printVersion: GOptionBox<boolean> = { value: false };
	const error: { value: GError | null } = { value: null };
	const result: GApplicationParseResult = {
		exitStatus: null, error: null, printVersion: false, options: null, dict: null, arguments: argv.slice(), runtime,
	};

	let options: GVariantDict | null;
	try {
		options = g_application_parse_command_line(application, args, printVersion, error, runtime);
	} catch (e) {
		if (e instanceof GOptionExit) {
			result.exitStatus = e.status;
			return result;
		}
		throw e;
	}

	if (!options) {
		result.error = error.value;
		runtime.printerr((error.value ? error.value.message : '(null)') + '\n');
		result.exitStatus = 1;
		return result;
	}

	result.arguments = args.value as string[];
	result.dict = options;
	result.options = options.end();
	result.printVersion = printVersion.value;

	// exit quickly with --version?
	if (printVersion.value) {
		const prgname = runtime.prgname;

		if (prgname != null) runtime.print(prgname + ' ' + application.version + '\n');
		else runtime.print(application.version + '\n');
		result.exitStatus = 0;
	}

	return result;
}
