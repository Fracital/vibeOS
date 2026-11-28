// GLib 2.86.0 glib/gscanner.c, the tokenizer gtk_accel_map_load_scanner
// drives: g_scanner_config_template with skip_comment_single and the
// ";\n" comment pair, one symbol (gtk_accel_path) in scope 0.
// Copyright (C) 1997, 1998 Tim Janik. SPDX-License-Identifier: LGPL-2.1-or-later.
// Input is the file's bytes as a Latin-1 string. Number tokens are only
// consumed, not converted: the accel map parser treats every non-string
// token the same way, and no number spelling can contain '(' ')' or '"'.

export const G_TOKEN_EOF = 0;
export const G_TOKEN_ERROR = 257;
export const G_TOKEN_INT = 261;
export const G_TOKEN_FLOAT = 263;
export const G_TOKEN_STRING = 264;
export const G_TOKEN_SYMBOL = 265;
export const G_TOKEN_IDENTIFIER = 266;
export const G_TOKEN_NONE = 256;
const G_TOKEN_COMMENT_SINGLE = 268;
const G_TOKEN_COMMENT_MULTI = 269;

const cset_skip_characters = ' \t\r\n';
const cset_identifier_first = 'abcdefghijklmnopqrstuvwxyz_ABCDEFGHIJKLMNOPQRSTUVWXYZ';
// G_CSET_a_2_z "_" G_CSET_A_2_Z G_CSET_DIGITS G_CSET_LATINS G_CSET_LATINC
const in_identifier_nth = (ch: number) => ch !== 0 && (cset_identifier_first.includes(String.fromCharCode(ch))
	|| (ch >= 0x30 && ch <= 0x39) || (ch >= 0xc0 && ch <= 0xff && ch !== 0xd7 && ch !== 0xf7));
const char_2_num = (ch: number, base: number) => {
	let n = -1;
	if (ch >= 0x30 && ch <= 0x39) n = ch - 0x30;
	else if (ch >= 0x41 && ch <= 0x5a) n = ch - 0x41 + 10;
	else if (ch >= 0x61 && ch <= 0x7a) n = ch - 0x61 + 10;
	return n < base ? n : -1;
};

export interface GScannerToken { token: number; string?: string; symbol?: string }

export class GScanner {
	private position = 0;
	token = G_TOKEN_NONE;
	value: GScannerToken = {token: G_TOKEN_NONE};
	next_token = G_TOKEN_NONE;
	private next_value: GScannerToken = {token: G_TOKEN_NONE};
	private readonly symbols = new Map<string, string>();
	constructor(private readonly text: string) {}

	// g_scanner_scope_add_symbol; config->case_sensitive is FALSE.
	g_scanner_scope_add_symbol(symbol: string): void { this.symbols.set(symbol.toLowerCase(), symbol); }

	// g_scanner_get_char: a NUL byte ends the input like its real end.
	private g_scanner_get_char(): number {
		if (this.position >= this.text.length) return 0;
		return this.text.charCodeAt(this.position++);
	}
	private g_scanner_peek_next_char(): number {
		return this.position < this.text.length ? this.text.charCodeAt(this.position) : 0;
	}

	// g_scanner_get_token_ll
	private g_scanner_get_token_ll(): GScannerToken {
		if (this.position >= this.text.length || this.token === G_TOKEN_EOF) return {token: G_TOKEN_EOF};
		let in_comment = false, in_string = false;
		let token = G_TOKEN_NONE, string: string | undefined;
		let ch = this.g_scanner_get_char();
		if (ch && cset_identifier_first.includes(String.fromCharCode(ch)) && in_identifier_nth(this.g_scanner_peek_next_char())) {
			// identifier_precedence: two or more identifier characters.
			string = String.fromCharCode(ch);
			do {
				string += String.fromCharCode(this.g_scanner_get_char());
			} while (in_identifier_nth(this.g_scanner_peek_next_char()));
			token = G_TOKEN_IDENTIFIER;
		} else if (ch === 0) {
			token = G_TOKEN_EOF;
		} else if (ch === 0x2f && this.g_scanner_peek_next_char() === 0x2a) {
			this.g_scanner_get_char();
			token = G_TOKEN_COMMENT_MULTI;
			in_comment = true;
			while ((ch = this.g_scanner_get_char()) !== 0) {
				if (ch === 0x2a && this.g_scanner_peek_next_char() === 0x2f) {
					this.g_scanner_get_char();
					in_comment = false;
					break;
				}
			}
		} else if (ch === 0x27 || ch === 0x22) {
			const quote = ch;
			token = G_TOKEN_STRING;
			in_string = true;
			string = '';
			while ((ch = this.g_scanner_get_char()) !== 0) {
				if (ch === quote) {
					in_string = false;
					break;
				}
				if (quote === 0x22 && ch === 0x5c) {
					ch = this.g_scanner_get_char();
					switch (ch) {
						case 0: break;
						case 0x5c: string += '\\'; break;
						case 0x6e: string += '\n'; break;
						case 0x74: string += '\t'; break;
						case 0x72: string += '\r'; break;
						case 0x62: string += '\b'; break;
						case 0x66: string += '\f'; break;
						default:
							if (ch >= 0x30 && ch <= 0x37) {
								let i = ch - 0x30;
								let fchar = this.g_scanner_peek_next_char();
								if (fchar >= 0x30 && fchar <= 0x37) {
									i = i * 8 + this.g_scanner_get_char() - 0x30;
									fchar = this.g_scanner_peek_next_char();
									if (fchar >= 0x30 && fchar <= 0x37) i = i * 8 + this.g_scanner_get_char() - 0x30;
								}
								// g_string_append_c keeps the low byte.
								string += String.fromCharCode(i & 0xff);
							} else {
								string += String.fromCharCode(ch);
							}
					}
					if (ch === 0) break;
				} else {
					string += String.fromCharCode(ch);
				}
			}
		} else if ((ch >= 0x30 && ch <= 0x39) || ch === 0x2e) {
			token = ch === 0x2e ? G_TOKEN_FLOAT : G_TOKEN_INT;
			for (;;) {
				const is_E = ch === 0x45 || ch === 0x65;
				const next = this.g_scanner_peek_next_char();
				if (char_2_num(next, 36) >= 0 || next === 0x2e || (is_E && (next === 0x2b || next === 0x2d))) ch = this.g_scanner_get_char();
				else break;
			}
		} else if (ch === 0x3b) {
			token = G_TOKEN_COMMENT_SINGLE;
			// A missing newline at EOF ends the comment without an error.
			while ((ch = this.g_scanner_get_char()) !== 0 && ch !== 0x0a) { /* comment text */ }
		} else {
			token = ch;
		}
		if (in_comment || in_string) return {token: G_TOKEN_ERROR};
		if (token === G_TOKEN_IDENTIFIER && string !== undefined) {
			const symbol = this.symbols.get(string.toLowerCase());
			if (symbol !== undefined) return {token: G_TOKEN_SYMBOL, symbol};
		}
		return {token, string};
	}

	// g_scanner_get_token_i: skip characters and comments are dropped.
	private g_scanner_get_token_i(): GScannerToken {
		let value: GScannerToken;
		do value = this.g_scanner_get_token_ll();
		while ((value.token > 0 && value.token < 256 && cset_skip_characters.includes(String.fromCharCode(value.token)))
			|| value.token === G_TOKEN_COMMENT_MULTI || value.token === G_TOKEN_COMMENT_SINGLE);
		return value;
	}

	// g_scanner_get_next_token
	g_scanner_get_next_token(): number {
		if (this.next_token !== G_TOKEN_NONE) {
			this.value = this.next_value;
			this.next_token = G_TOKEN_NONE;
		} else {
			this.value = this.g_scanner_get_token_i();
		}
		this.token = this.value.token;
		return this.token;
	}

	// g_scanner_peek_next_token
	g_scanner_peek_next_token(): number {
		if (this.next_token === G_TOKEN_NONE) {
			this.next_value = this.g_scanner_get_token_i();
			this.next_token = this.next_value.token;
		}
		return this.next_token;
	}

	// g_scanner_eof
	g_scanner_eof(): boolean { return this.token === G_TOKEN_EOF || this.token === G_TOKEN_ERROR; }
}
