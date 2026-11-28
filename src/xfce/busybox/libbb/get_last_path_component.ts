// BusyBox 1.37.0, libbb/get_last_path_component.c (GPL-2.0-or-later).
// Copyright (C) 2001 Manuel Novoa III <mjn3@codepoet.org>.
// All of it ported. C strings; a returned "pointer into the string" is
// the tail. bb_get_last_path_component_strip returns the new string too
// (C writes NULs into its argument): { path, last }.

import { last_char_is } from './last_char_is.ts';

export function bb_basename(name: string): string {
	const cp = name.lastIndexOf('/');
	if (cp >= 0) return name.slice(cp + 1);
	return name;
}

export function bb_get_last_path_component_nostrip(path: string): string {
	const slash = path.lastIndexOf('/');
	if (slash < 0 || (slash === 0 && path.length === 1)) return path;
	return path.slice(slash + 1);
}

export function bb_get_last_path_component_strip(path: string): { path: string; last: string } {
	let slash = last_char_is(path, '/');
	if (slash >= 0) {
		while (path[slash] === '/' && slash !== 0) {
			path = path.slice(0, slash);
			slash--;
		}
	}
	return { path, last: bb_get_last_path_component_nostrip(path) };
}
