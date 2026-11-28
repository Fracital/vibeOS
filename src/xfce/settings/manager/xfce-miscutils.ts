// libxfce4util 4.21.0 libxfce4util/xfce-miscutils.c:
// xfce_expand_desktop_entry_field_codes, with xfce-string.c
// xfce_g_string_append_quoted. SPDX-License-Identifier: LGPL-2.0-or-later
import { gShellQuote } from './gshell';

// g_file_new_for_uri + g_file_get_path: only file: URIs have a local path.
function uriPath(uri: string): string | null {
	if (!/^file:\/\//i.test(uri)) return null;
	const rest = uri.slice(7);
	const path = rest.startsWith('/') ? rest : rest.slice(rest.indexOf('/'));
	try { return decodeURIComponent(path); } catch { return null; }
}

// xfce-miscutils.c xfce_expand_desktop_entry_field_codes. findXfceOpen is
// g_find_program_in_path ("xfce-open"), asked only when requiresTerminal.
export async function xfceExpandDesktopEntryFieldCodes(
	command: string | undefined, uriList: readonly string[] | null, icon: string | undefined,
	name: string | undefined, uri: string | undefined, requiresTerminal: boolean,
	findXfceOpen?: () => Promise<boolean>,
): Promise<string | null> {
	if (command == null) return null;
	let string = '';
	if (requiresTerminal) {
		if (await findXfceOpen?.()) string += 'xfce-open --launch TerminalEmulator ';
		else string += 'exo-open --launch TerminalEmulator ';
	}
	const uris = uriList ?? [];
	for (let p = 0; p < command.length; ++p) {
		if (command[p] === '%' && p + 1 < command.length) {
			const code = command[++p];
			switch (code) {
			case 'f':
			case 'F':
				for (let i = 0; i < uris.length; i++) {
					const filename = uriPath(uris[i]);
					if (filename !== null) string += gShellQuote(filename);
					if (code === 'f') break;
					if (i + 1 < uris.length) string += ' ';
				}
				break;
			case 'u':
			case 'U':
				for (let i = 0; i < uris.length; i++) {
					string += gShellQuote(uris[i]);
					if (code === 'u') break;
					if (i + 1 < uris.length) string += ' ';
				}
				break;
			case 'i':
				if (icon) string += '--icon ' + gShellQuote(icon);
				break;
			case 'c':
				if (name) string += gShellQuote(name);
				break;
			case 'k':
				if (uri) string += gShellQuote(uri);
				break;
			case '%':
				string += '%';
				break;
			// any other field code is dropped, as the C switch has no default
			}
		} else string += command[p];
	}
	return string;
}
