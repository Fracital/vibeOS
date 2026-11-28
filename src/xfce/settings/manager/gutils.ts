// GLib glib/gutils.c (2.86.0, the GLib of the wasm build):
// g_find_program_in_path and g_find_program_for_path (Unix branch), used by
// garcon's TryExec and Exec visibility checks.
// SPDX-License-Identifier: LGPL-2.1-or-later
import type { FileSystem } from '../../../vgtk/platform';

export interface ProgramLookup {
	fs: Pick<FileSystem, 'stat'>;
	/** The process environment, for PATH. */
	env: Readonly<Record<string, string>>;
	/** g_get_current_dir of the process. */
	cwd: string;
}

function buildFilename(...parts: string[]): string {
	return parts.join('/').replace(/\/{2,}/g, '/');
}

// g_file_test (G_FILE_TEST_IS_EXECUTABLE) && !g_file_test (G_FILE_TEST_IS_DIR)
async function isExecutableFile(lookup: ProgramLookup, path: string): Promise<boolean> {
	try {
		const info = await lookup.fs.stat(path.startsWith('/') ? path : buildFilename(lookup.cwd, path));
		return !info.directory && info.executable === true;
	} catch {
		return false;
	}
}

// gutils.c g_find_program_for_path, with working_dir NULL
export async function gFindProgramForPath(lookup: ProgramLookup, program: string, path?: string): Promise<string | null> {
	if (program.startsWith('/') || program.includes('/')) {
		if (await isExecutableFile(lookup, program))
			return program.startsWith('/') ? program : buildFilename(lookup.cwd, program);
		if (program.startsWith('/')) return null;
	}
	// "/bin:/usr/bin:." when PATH is unset; empty elements mean the
	// current directory.
	const search = path ?? lookup.env.PATH ?? '/bin:/usr/bin:.';
	for (const dir of search.split(':')) {
		const startp = dir === '' ? program : dir + '/' + program;
		if (await isExecutableFile(lookup, startp))
			return startp.startsWith('/') ? startp : buildFilename(lookup.cwd, startp);
	}
	return null;
}

// gutils.c g_find_program_in_path
export function gFindProgramInPath(lookup: ProgramLookup, program: string): Promise<string | null> {
	return gFindProgramForPath(lookup, program);
}
