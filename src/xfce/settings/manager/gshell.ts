// GLib glib/gshell.c (2.86.0, the GLib of the wasm build): g_shell_quote,
// g_shell_unquote and g_shell_parse_argv, as libxfce4ui's
// xfce_spawn_command_line and garcon's item visibility call them.
// SPDX-License-Identifier: LGPL-2.1-or-later
//
// GLib walks bytes; every character it treats specially is ASCII, so
// walking UTF-16 code units gives the same tokens. Error texts are GLib's
// (the guest has no translations), with its curly quotes as escapes.

export class GShellError extends Error {}

const open = '\u201c', close = '\u201d';

// gshell.c unquote_string_inplace: returns the unquoted text and the index
// after the closing quote of the quoted run starting at start.
function unquoteStringInplace(str: string, start: number): { text: string; end: number } {
	const quoteChar = str[start];
	if (quoteChar !== '"' && quoteChar !== '\'')
		throw new GShellError('Quoted text doesn\u2019t begin with a quotation mark');
	let s = start + 1, dest = '';
	if (quoteChar === '"') {
		while (s < str.length) {
			const c = str[s];
			if (c === '"') return { text: dest, end: s + 1 };
			if (c === '\\') {
				++s;
				const next = str[s];
				if (next === '"' || next === '\\' || next === '`' || next === '$' || next === '\n') {
					dest += next;
					++s;
				} else dest += '\\';
				continue;
			}
			dest += c;
			++s;
		}
	} else {
		while (s < str.length) {
			if (str[s] === '\'') return { text: dest, end: s + 1 };
			dest += str[s++];
		}
	}
	throw new GShellError('Unmatched quotation mark in command line or other shell-quoted text');
}

// gshell.c g_shell_quote
export function gShellQuote(unquoted: string): string {
	return '\'' + unquoted.replace(/'/g, '\'\\\'\'') + '\'';
}

// gshell.c g_shell_unquote
export function gShellUnquote(quoted: string): string {
	let start = 0, retval = '';
	while (start < quoted.length) {
		while (start < quoted.length && quoted[start] !== '"' && quoted[start] !== '\'') {
			if (quoted[start] === '\\') {
				++start;
				if (start < quoted.length) {
					if (quoted[start] !== '\n') retval += quoted[start];
					++start;
				}
			} else retval += quoted[start++];
		}
		if (start < quoted.length) {
			const { text, end } = unquoteStringInplace(quoted, start);
			retval += text;
			start = end;
		}
	}
	return retval;
}

// gshell.c tokenize_command_line
function tokenizeCommandLine(commandLine: string): string[] {
	let currentQuote = '';
	let currentToken: string | undefined;
	const retval: string[] = [];
	let quoted = false;
	const delimit = () => {
		if (currentToken === undefined) return;
		retval.push(currentToken);
		currentToken = undefined;
	};
	for (let p = 0; p < commandLine.length; p++) {
		const c = commandLine[p];
		if (currentQuote === '\\') {
			// backslash-newline becomes nothing; other escapes are kept for
			// g_shell_unquote after tokenization
			if (c !== '\n') currentToken = (currentToken ?? '') + '\\' + c;
			currentQuote = '';
		} else if (currentQuote === '#') {
			while (p < commandLine.length && commandLine[p] !== '\n') ++p;
			currentQuote = '';
			if (p >= commandLine.length) break;
		} else if (currentQuote) {
			if (c === currentQuote && !(currentQuote === '"' && quoted)) currentQuote = '';
			currentToken = (currentToken ?? '') + c;
		} else {
			switch (c) {
			case '\n':
				delimit();
				break;
			case ' ':
			case '\t':
				if (currentToken !== undefined && currentToken.length > 0) delimit();
				break;
			case '\'':
			case '"':
				currentToken = (currentToken ?? '') + c;
				currentQuote = c;
				break;
			case '\\':
				currentQuote = c;
				break;
			case '#':
				if (p === 0 || commandLine[p - 1] === ' ' || commandLine[p - 1] === '\n') currentQuote = c;
				else currentToken = (currentToken ?? '') + c;
				break;
			default:
				currentToken = (currentToken ?? '') + c;
				break;
			}
		}
		// consecutive backslashes, counted mod 2, mark an escaped double quote
		quoted = c === '\\' ? !quoted : false;
	}
	delimit();
	if (currentQuote) {
		if (currentQuote === '\\')
			throw new GShellError('Text ended just after a ' + open + '\\' + close + ' character. (The text was ' + open + commandLine + close + ')');
		if (currentQuote === '#') throw new GShellError('Text was empty (or contained only whitespace)');
		throw new GShellError('Text ended before matching quote was found for ' + currentQuote + '. (The text was ' + open + commandLine + close + ')');
	}
	if (!retval.length) throw new GShellError('Text was empty (or contained only whitespace)');
	return retval;
}

// gshell.c g_shell_parse_argv
export function gShellParseArgv(commandLine: string): string[] {
	return tokenizeCommandLine(commandLine).map(gShellUnquote);
}
