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

// apply one --gdk-debug or --gdk-no-debug value to the current flags
export function applyGdkDebug(flags: Set<string>, name: string, value: string, stderr: (text: string) => void): Set<string> | undefined {
	const parsed = parseGdkDebug(value, stderr);
	if (!parsed.size && value !== '') return undefined;
	return name === 'gdk-debug' ? new Set([...flags, ...parsed]) : new Set([...flags].filter(key => !parsed.has(key)));
}

// g_message through the default GLib handler: no program prefix at
// MESSAGE level
const gdkMessage = (text: string, now: Date) => {
	const pad = (n: number, w = 2) => String(n).padStart(w, '0');
	return 'Gdk-Message: ' + pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds()) + '.' + pad(now.getMilliseconds(), 3) + ': ' + text + '\n';
};
// gdk_display_open with the misc flag: GDK_NOTE before each backend it
// tries, and the Broadway backend's note when it cannot reach a named
// display (the wasm socket layer has no such address family)
export function gdkOpenDisplayNotes(named: boolean, now = new Date()): string {
	return gdkMessage('Trying broadway backend', now) +
		(named ? gdkMessage('Unable to init Broadway server: Unable to create socket: Address family not supported by protocol\n', now) : '');
}
export const gdkTryingBackend = (now = new Date()) => gdkOpenDisplayNotes(false, now);
