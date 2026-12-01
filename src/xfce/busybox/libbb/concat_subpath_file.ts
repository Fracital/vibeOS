// BusyBox 1.37.0, libbb/concat_subpath_file.c (GPL-2.0-or-later).
// Copyright (C) (C) 2003  Vladimir Oleynik  <dzo@simtreas.ru>
import { concat_path_file } from './executable.ts';

export const DOT_OR_DOTDOT = (s: string): boolean => s === '.' || s === '..';

export function concat_subpath_file(path: string, f: string | null): string | null {
	if (f !== null && DOT_OR_DOTDOT(f)) return null;
	return concat_path_file(path, f ?? '');
}
