// GTK 3.24.53 gtk/gtkaccelmap.c (f90db028) with
// wasm/xfce/patches/gtk-3.24.53-accel-map-save-one-write.patch, the
// accelerator map of the xfdesktop-settings process.
// Copyright (C) 1998, 2001 Tim Janik. SPDX-License-Identifier: LGPL-2.1-or-later.
// Accel paths are byte strings (one Latin-1 char per byte), as GTK keys its
// table by the C string. No GtkAccelGroup is connected to an accel path in
// this process (the shortcuts editor only reads and changes the map), so
// internal_change_entry always takes its "nobody's interested" branch.
import { GHashTable, g_str_hash } from '../glib/ghash';
import { GScanner, G_TOKEN_NONE, G_TOKEN_STRING, G_TOKEN_SYMBOL } from '../glib/gscanner';
import { latin1ToBytes } from '../glib/gstrfuncs';
import { GTK_DEFAULT_ACCEL_MOD_MASK, gtkAcceleratorParse as gtk_accelerator_parse } from '../../../vgtk/widgets/gtkAccelerator';

interface AccelEntry {
	accel_path: string;
	accel_key: number;
	accel_mods: number;
	std_accel_key: number;
	std_accel_mods: number;
	changed: boolean;
}
export type GtkAccelMapChanged = (accel_path: string, accel_key: number, accel_mods: number) => void;
export type GtkAccelMapForeach = (accel_path: string, accel_key: number, accel_mods: number, changed: boolean) => void;

export class GtkAccelMap {
	private readonly accel_entry_ht = new GHashTable<AccelEntry, AccelEntry>(
		entry => g_str_hash(latin1ToBytes(entry.accel_path)),
		(a, b) => a.accel_path === b.accel_path,
	);
	private readonly handlers = new Map<number, GtkAccelMapChanged>();
	private next_handler = 1;

	// g_signal_connect (gtk_accel_map_get (), "changed", ...)
	connect_changed(handler: GtkAccelMapChanged): number {
		const id = this.next_handler++;
		this.handlers.set(id, handler);
		return id;
	}
	disconnect(id: number): void { this.handlers.delete(id); }

	// g_signal_emit_by_name (accel_map, "changed", path, key, mods): handlers
	// run in connection order.
	emit_changed(accel_path: string, accel_key: number, accel_mods: number): void {
		for (const handler of [...this.handlers.values()]) handler(accel_path, accel_key, accel_mods);
	}

	// accel_path_lookup
	private accel_path_lookup(accel_path: string): AccelEntry | undefined {
		return this.accel_entry_ht.g_hash_table_lookup({accel_path} as AccelEntry);
	}

	// _gtk_accel_path_is_valid
	static _gtk_accel_path_is_valid(accel_path: string): boolean {
		if (!accel_path || accel_path[0] !== '<' || accel_path[1] === '<' || accel_path[1] === '>' || !accel_path[1]) return false;
		const p = accel_path.indexOf('>');
		if (p < 0 || (p + 1 < accel_path.length && accel_path[p + 1] !== '/')) return false;
		return true;
	}

	// do_accel_map_changed
	private do_accel_map_changed(entry: AccelEntry): void {
		this.emit_changed(entry.accel_path, entry.accel_key, entry.accel_mods);
	}

	// gtk_accel_map_add_entry
	gtk_accel_map_add_entry(accel_path: string, accel_key: number, accel_mods: number): void {
		if (!GtkAccelMap._gtk_accel_path_is_valid(accel_path)) return;
		if (!accel_key) accel_mods = 0;
		else accel_mods = (accel_mods & GTK_DEFAULT_ACCEL_MOD_MASK) >>> 0;
		const entry = this.accel_path_lookup(accel_path);
		if (entry) {
			if (!entry.std_accel_key && !entry.std_accel_mods && (accel_key || accel_mods)) {
				entry.std_accel_key = accel_key;
				entry.std_accel_mods = accel_mods;
				if (!entry.changed) this.gtk_accel_map_change_entry(entry.accel_path, accel_key, accel_mods, true);
			}
		} else {
			const created: AccelEntry = {accel_path, std_accel_key: accel_key, std_accel_mods: accel_mods, accel_key, accel_mods, changed: false};
			this.accel_entry_ht.g_hash_table_insert(created, created);
			this.do_accel_map_changed(created);
		}
	}

	// gtk_accel_map_lookup_entry
	gtk_accel_map_lookup_entry(accel_path: string): { accel_key: number; accel_mods: number } | undefined {
		if (!GtkAccelMap._gtk_accel_path_is_valid(accel_path)) return undefined;
		const entry = this.accel_path_lookup(accel_path);
		return entry && {accel_key: entry.accel_key, accel_mods: entry.accel_mods};
	}

	// internal_change_entry, simulate FALSE, no accel groups.
	private internal_change_entry(accel_path: string, accel_key: number, accel_mods: number): boolean {
		let entry = this.accel_path_lookup(accel_path);
		if (!entry) {
			this.gtk_accel_map_add_entry(accel_path, 0, 0);
			entry = this.accel_path_lookup(accel_path)!;
			entry.accel_key = accel_key;
			entry.accel_mods = accel_mods;
			entry.changed = true;
			this.do_accel_map_changed(entry);
			return true;
		}
		if (entry.accel_key === accel_key && entry.accel_mods === accel_mods) {
			entry.changed = true;
			return false;
		}
		entry.accel_key = accel_key;
		entry.accel_mods = accel_mods;
		entry.changed = true;
		this.do_accel_map_changed(entry);
		return true;
	}

	// gtk_accel_map_change_entry
	gtk_accel_map_change_entry(accel_path: string, accel_key: number, accel_mods: number, _replace: boolean): boolean {
		if (!GtkAccelMap._gtk_accel_path_is_valid(accel_path)) return false;
		return this.internal_change_entry(accel_path, accel_key, accel_key ? accel_mods : 0);
	}

	// accel_map_parse_accel_path
	private accel_map_parse_accel_path(scanner: GScanner): number {
		scanner.g_scanner_get_next_token();
		if (scanner.token !== G_TOKEN_STRING) return G_TOKEN_STRING;
		if (scanner.g_scanner_peek_next_token() !== G_TOKEN_STRING) {
			scanner.g_scanner_get_next_token();
			return G_TOKEN_STRING;
		}
		const path = scanner.value.string!;
		scanner.g_scanner_get_next_token();
		const accel = scanner.value.string!;
		this.gtk_accel_map_add_entry(path, 0, 0);
		const {key, mods} = gtk_accelerator_parse(accel);
		this.gtk_accel_map_change_entry(path, key, mods, true);
		return scanner.g_scanner_get_next_token() !== 0x29 ? 0x29 : G_TOKEN_NONE;
	}

	// accel_map_parse_statement
	private accel_map_parse_statement(scanner: GScanner): void {
		scanner.g_scanner_get_next_token();
		const expected_token = scanner.token === G_TOKEN_SYMBOL ? this.accel_map_parse_accel_path(scanner) : G_TOKEN_SYMBOL;
		if (expected_token !== G_TOKEN_NONE) {
			let level = 1;
			if (scanner.token === 0x29) level--;
			if (scanner.token === 0x28) level++;
			while (!scanner.g_scanner_eof() && level > 0) {
				scanner.g_scanner_get_next_token();
				if (scanner.token === 0x28) level++;
				else if (scanner.token === 0x29) level--;
			}
		}
	}

	// gtk_accel_map_load_scanner on the file's bytes (gtk_accel_map_load_fd).
	gtk_accel_map_load_scanner(text: string): void {
		const scanner = new GScanner(text);
		scanner.g_scanner_scope_add_symbol('gtk_accel_path');
		scanner.g_scanner_peek_next_token();
		while (scanner.next_token === 0x28) {
			scanner.g_scanner_get_next_token();
			this.accel_map_parse_statement(scanner);
			scanner.g_scanner_peek_next_token();
		}
	}

	// g_hash_table_slist_values prepends while g_hash_table_foreach walks
	// the buckets, so the list runs from the last bucket to the first.
	private g_hash_table_slist_values(): AccelEntry[] {
		const slist: AccelEntry[] = [];
		this.accel_entry_ht.g_hash_table_foreach((_key, value) => slist.unshift(value));
		return slist;
	}

	// gtk_accel_map_foreach; no filters are added in this process, so it
	// visits what gtk_accel_map_foreach_unfiltered visits.
	gtk_accel_map_foreach(foreach_func: GtkAccelMapForeach): void {
		for (const entry of this.g_hash_table_slist_values()) {
			const changed = entry.accel_key !== entry.std_accel_key || entry.accel_mods !== entry.std_accel_mods;
			foreach_func(entry.accel_path, entry.accel_key, entry.accel_mods, changed);
		}
	}

	// gtk_accel_map_foreach_unfiltered
	gtk_accel_map_foreach_unfiltered(foreach_func: GtkAccelMapForeach): void {
		this.gtk_accel_map_foreach(foreach_func);
	}
}
