// GNU coreutils 9.7, src/relpath.c (GPL-3.0-or-later).
// Copyright (C) 2012-2025 Free Software Foundation, Inc.
// The caller receives a string instead of a C output buffer.

function path_common_prefix(path1: string, path2: string): number {
	let i = 0;
	let ret = 0;
	if ((path1[1] === '/') !== (path2[1] === '/')) return 0;
	while (i < path1.length && i < path2.length) {
		if (path1[i] !== path2[i]) break;
		if (path1[i] === '/') ret = i + 1;
		i++;
	}
	if ((i === path1.length && i === path2.length) || (i === path1.length && path2[i] === '/') || (i === path2.length && path1[i] === '/')) ret = i;
	return ret;
}

function buffer_or_output(str: string, output: string[]): void {
	output.push(str);
}

export function relpath(can_fname: string, can_reldir: string): string | null {
	const output: string[] = [];
	const common_index = path_common_prefix(can_reldir, can_fname);
	if (!common_index) return null;
	const relto_suffix = can_reldir.slice(common_index).replace(/^\//, '');
	const fname_suffix = can_fname.slice(common_index).replace(/^\//, '');
	if (relto_suffix) {
		buffer_or_output('..', output);
		for (const c of relto_suffix) if (c === '/') buffer_or_output('/..', output);
		if (fname_suffix) {
			buffer_or_output('/', output);
			buffer_or_output(fname_suffix, output);
		}
	} else buffer_or_output(fname_suffix || '.', output);
	return output.join('');
}
