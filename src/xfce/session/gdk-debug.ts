// GTK 3.24 gdk/gdk.c (gdk_debug_keys, gdk_arg_debug_cb, gdk_arg_no_debug_cb,
// gdk_pre_parse) and GLib 2.86 g_parse_debug_string, for the wasm GTK, which
// is built with G_ENABLE_DEBUG. LGPL-2.1-or-later.
const keys = ['events', 'misc', 'dnd', 'xim', 'nograbs', 'input', 'cursor', 'multihead', 'xinerama', 'draw', 'eventloop', 'frames', 'settings', 'opengl'] as const;

// debug_key_matches: case-insensitive, '_' equals '-', whole key
const matches = (key: string, token: string) => key.length === token.length && [...key].every((c, i) => (c === '_' ? '-' : c.toLowerCase()) === (token[i] === '_' ? '-' : token[i].toLowerCase()));

// g_parse_debug_string over the GDK keys; "help" prints them to stderr
export function parseGdkDebug(text: string, stderr: (text: string) => void): Set<string> {
	const result = new Set<string>();
	if (text.toLowerCase() === 'help') {
		stderr('Supported debug values: ' + keys.join(' ') + ' all help\n');
		return result;
	}
	let invert = false;
	for (const token of text.split(/[:;, \t]/)) {
		if (matches('all', token)) invert = true;
		else for (const key of keys) if (matches(key, token)) result.add(key);
	}
	return invert ? new Set(keys.filter(key => !result.has(key))) : result;
}

export interface GdkDebugState { flags: Set<string>; error?: string }

// $GDK_DEBUG first (gdk_pre_parse), then each --gdk-debug and --gdk-no-debug
// in argument order. A non-empty value that names no key is a GOption error.
export function gdkDebugFlags(env: Readonly<Record<string, string>>, options: readonly [name: string, value: string][], stderr: (text: string) => void): GdkDebugState {
	let flags = env.GDK_DEBUG !== undefined ? parseGdkDebug(env.GDK_DEBUG, stderr) : new Set<string>();
	for (const [name, value] of options) {
		const parsed = parseGdkDebug(value, stderr);
		if (!parsed.size && value !== '') return { flags, error: 'Error parsing option --' + name };
		flags = name === 'gdk-debug' ? new Set([...flags, ...parsed]) : new Set([...flags].filter(key => !parsed.has(key)));
	}
	return { flags };
}

// g_message through the default GLib handler: no program prefix at
// MESSAGE level; GDK_NOTE (MISC, ...) before each backend it tries
export function gdkTryingBackend(now = new Date()): string {
	const pad = (n: number, w = 2) => String(n).padStart(w, '0');
	return 'Gdk-Message: ' + pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds()) + '.' + pad(now.getMilliseconds(), 3) + ': Trying broadway backend\n';
}
