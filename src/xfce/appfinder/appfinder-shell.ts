// GLib glib/gshell.c g_shell_parse_argv, used by appfinder-window.c and
// appfinder-model.c. Its own module so the model and window do not import
// each other.

// g_shell_parse_argv tokenization, without expansion, globbing or a shell subprocess.
export function shellParseArgv(text: string): string[] {
	const argv: string[] = [];
	let token = '';
	let started = false;
	let quote: "'" | '"' | undefined;
	const flush = () => {
		if (started) argv.push(token);
		token = '';
		started = false;
	};
	for (let p = 0; p < text.length; p++) {
		const ch = text[p];
		if (quote === "'") {
			if (ch === "'") quote = undefined;
			else token += ch;
		} else if (quote === '"') {
			if (ch === '"') quote = undefined;
			else if (ch === '\\' && p + 1 < text.length && /["\\`$\n]/.test(text[p + 1])) {
				const escaped = text[++p];
				token += escaped;
			} else token += ch;
		} else if (ch === '"' || ch === "'") {
			started = true;
			quote = ch;
		} else if (ch === '\\') {
			if (++p === text.length) throw new Error('Text ended just after a \u201c\\\u201d character. (The text was \u201c' + text + '\u201d)');
			if (text[p] !== '\n') {
				started = true;
				token += text[p];
			}
		} else if (ch === '#' && (p === 0 || text[p - 1] === ' ' || text[p - 1] === '\n')) {
			while (p + 1 < text.length && text[p + 1] !== '\n') p++;
		} else if (/[ \t\n]/.test(ch)) flush();
		else {
			started = true;
			token += ch;
		}
	}
	if (quote) throw new Error('Text ended before matching quote was found for ' + quote + '. (The text was \u201c' + text + '\u201d)');
	flush();
	if (!argv.length) throw new Error('Text was empty (or contained only whitespace)');
	return argv;
}
