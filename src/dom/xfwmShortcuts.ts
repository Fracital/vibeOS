// The xfwm4 keyboard shortcuts: the /xfwm4 tree of the xfce4-keyboard-shortcuts
// channel, which the Keyboard tab of xfwm4-settings edits. As in libxfce4ui's
// xfce-shortcuts-provider.c, the "xfwm4" provider reads /xfwm4/custom while
// /xfwm4/custom/override is true and /xfwm4/default otherwise. Each property
// is named by a GTK accelerator and holds an xfwm4 action ("close_window_key").
// The native session's xfconfd owns the tree; xfwmBridge.ts copies it here.
// Until it has (and in the lite build) the defaults below apply, which are the
// /xfwm4/default tree of libxfce4ui 4.21.9 xfce4-keyboard-shortcuts.xml.

// every action of libxfce4ui's xfce-shortcuts-xfwm4.c, in its order
export const xfwmActions = [
	'popup_menu_key', 'up_key', 'down_key', 'left_key', 'right_key', 'cancel_key',
	'cycle_windows_key', 'cycle_reverse_windows_key', 'switch_window_key', 'switch_application_key',
	'close_window_key', 'maximize_horiz_key', 'maximize_vert_key', 'maximize_window_key', 'hide_window_key',
	'move_window_key', 'resize_window_key', 'shade_window_key', 'stick_window_key', 'raise_window_key',
	'lower_window_key', 'raiselower_window_key', 'fill_window_key', 'fill_horiz_key', 'fill_vert_key',
	'above_key', 'fullscreen_key',
	'move_window_to_monitor_down_key', 'move_window_to_monitor_left_key', 'move_window_to_monitor_right_key',
	'move_window_to_monitor_up_key',
	'move_window_up_workspace_key', 'move_window_down_workspace_key', 'move_window_left_workspace_key',
	'move_window_right_workspace_key', 'move_window_prev_workspace_key', 'move_window_next_workspace_key',
	...Array.from({ length: 12 }, (_, i) => `move_window_workspace_${i + 1}_key`),
	'tile_up_key', 'tile_down_key', 'tile_left_key', 'tile_right_key',
	'tile_up_left_key', 'tile_up_right_key', 'tile_down_left_key', 'tile_down_right_key',
	'show_desktop_key', 'up_workspace_key', 'down_workspace_key', 'left_workspace_key', 'right_workspace_key',
	'prev_workspace_key', 'next_workspace_key',
	...Array.from({ length: 12 }, (_, i) => `workspace_${i + 1}_key`),
	'add_workspace_key', 'add_adjacent_workspace_key', 'del_workspace_key', 'del_active_workspace_key',
] as const;
export type XfwmAction = (typeof xfwmActions)[number];
const actionSet: ReadonlySet<string> = new Set(xfwmActions);
export const isXfwmAction = (value: string): value is XfwmAction => actionSet.has(value);

// move_window_left_key, move_window_right_key and move_window_up_key name no
// action xfwm4 4.20 reads (settings.c parseShortcut () wants
// move_window_left_workspace_key and so on), so they bind nothing, as on XFCE
export const xfwmDefaultShortcuts: Readonly<Record<string, string>> = Object.freeze({
	'<Alt>Insert': 'add_workspace_key',
	Escape: 'cancel_key',
	Left: 'left_key',
	Right: 'right_key',
	Up: 'up_key',
	Down: 'down_key',
	'<Alt>Tab': 'cycle_windows_key',
	'<Alt><Shift>Tab': 'cycle_reverse_windows_key',
	// An alternate chord for browsers whose host grabs Alt+Tab.
	'<Primary><Alt>grave': 'cycle_windows_key',
	'<Primary><Alt><Shift>grave': 'cycle_reverse_windows_key',
	'<Alt>Delete': 'del_workspace_key',
	'<Primary><Alt>Down': 'down_workspace_key',
	'<Primary><Alt>Left': 'left_workspace_key',
	'<Shift><Alt>Page_Down': 'lower_window_key',
	'<Alt>F4': 'close_window_key',
	'<Alt>F6': 'stick_window_key',
	'<Alt>F7': 'move_window_key',
	'<Alt>F8': 'resize_window_key',
	'<Alt>F9': 'hide_window_key',
	'<Alt>F10': 'maximize_window_key',
	'<Alt>F11': 'fullscreen_key',
	'<Alt>F12': 'above_key',
	'<Primary><Shift><Alt>Left': 'move_window_left_key',
	'<Primary><Alt>End': 'move_window_next_workspace_key',
	'<Primary><Alt>Home': 'move_window_prev_workspace_key',
	'<Primary><Shift><Alt>Right': 'move_window_right_key',
	'<Primary><Shift><Alt>Up': 'move_window_up_key',
	...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`<Primary><Alt>KP_${i + 1}`, `move_window_workspace_${i + 1}_key`])),
	'<Alt>space': 'popup_menu_key',
	'<Shift><Alt>Page_Up': 'raise_window_key',
	'<Primary><Alt>Right': 'right_workspace_key',
	'<Super>d': 'show_desktop_key',
	'<Primary><Alt>Up': 'up_workspace_key',
	'<Super>Tab': 'switch_window_key',
	...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`<Primary>F${i + 1}`, `workspace_${i + 1}_key`])),
	'<Super>KP_Left': 'tile_left_key',
	'<Super>KP_Right': 'tile_right_key',
	'<Super>KP_Down': 'tile_down_key',
	'<Super>KP_Up': 'tile_up_key',
	'<Super>KP_Page_Up': 'tile_up_right_key',
	'<Super>KP_Home': 'tile_up_left_key',
	'<Super>KP_End': 'tile_down_left_key',
	'<Super>KP_Next': 'tile_down_right_key',
});

// A parsed accelerator. key is a KeyboardEvent.key in lower case, or code a
// KeyboardEvent.code for keypad keys, whose key depends on Num Lock.
export interface XfwmAccelerator {
	ctrl: boolean;
	alt: boolean;
	shift: boolean;
	meta: boolean;
	key?: string;
	code?: string;
}

// X keysym names (gdk_keyval_name) to KeyboardEvent.key
const keysyms: Readonly<Record<string, string>> = {
	space: ' ', Tab: 'Tab', ISO_Left_Tab: 'Tab', Return: 'Enter', Escape: 'Escape', BackSpace: 'Backspace',
	Delete: 'Delete', Insert: 'Insert', Home: 'Home', End: 'End', Page_Up: 'PageUp', Prior: 'PageUp',
	Page_Down: 'PageDown', Next: 'PageDown', Left: 'ArrowLeft', Right: 'ArrowRight', Up: 'ArrowUp',
	Down: 'ArrowDown', Print: 'PrintScreen', Menu: 'ContextMenu', Pause: 'Pause',
	XF86WWW: 'LaunchWebBrowser', HomePage: 'BrowserHome', XF86Mail: 'LaunchMail', XF86Display: 'DisplayToggleIntExt',
};
// keypad keysyms: the key's KeyboardEvent.code
const keypad: Readonly<Record<string, string>> = {
	Left: 'Numpad4', Right: 'Numpad6', Up: 'Numpad8', Down: 'Numpad2', Home: 'Numpad7', End: 'Numpad1',
	Page_Up: 'Numpad9', Prior: 'Numpad9', Page_Down: 'Numpad3', Next: 'Numpad3', Begin: 'Numpad5',
	Insert: 'Numpad0', Delete: 'NumpadDecimal', Enter: 'NumpadEnter', Add: 'NumpadAdd',
	Subtract: 'NumpadSubtract', Multiply: 'NumpadMultiply', Divide: 'NumpadDivide',
};

// gtk_accelerator_parse () for the names xfwm4-settings writes. Returns null
// for an accelerator a browser cannot see: Hyper, Mod2 to Mod5 other than
// Super (Mod4), and keysyms without a KeyboardEvent counterpart.
export const parseXfwmAccelerator = (text: string): XfwmAccelerator | null => {
	const accel: XfwmAccelerator = { ctrl: false, alt: false, shift: false, meta: false };
	let rest = text.trim();
	for (;;) {
		const match = /^<([A-Za-z0-9_]+)>/.exec(rest);
		if (!match) break;
		rest = rest.slice(match[0].length);
		switch (match[1].toLowerCase()) {
			case 'primary': case 'control': case 'ctrl': case 'ctl': accel.ctrl = true; break;
			case 'shift': case 'shft': accel.shift = true; break;
			case 'alt': case 'mod1': accel.alt = true; break;
			case 'super': case 'mod4': case 'meta': accel.meta = true; break;
			case 'release': break;
			default: return null;
		}
	}
	if (!rest) return null;
	if (rest === 'grave') {
		accel.code = 'Backquote';
		return accel;
	}
	if (rest.startsWith('KP_')) {
		const name = rest.slice(3);
		if (/^[0-9]$/.test(name)) accel.code = 'Numpad' + name;
		else if (keypad[name]) accel.code = keypad[name];
		else return null;
		return accel;
	}
	if (keysyms[rest]) accel.key = keysyms[rest].toLowerCase();
	else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(rest)) accel.key = rest.toLowerCase();
	else if (rest.length === 1) accel.key = rest.toLowerCase();
	else return null;
	return accel;
};

export const matchesXfwmAccelerator = (accel: XfwmAccelerator, event: KeyboardEvent): boolean => {
	if (accel.ctrl !== event.ctrlKey || accel.alt !== event.altKey || accel.meta !== event.metaKey) return false;
	if (accel.code) return accel.code === event.code && accel.shift === event.shiftKey;
	if (accel.shift !== event.shiftKey) return false;
	return accel.key === event.key.toLowerCase();
};

const cacheKey = 'vibeos.xfwm4.shortcuts.v1';
interface Binding {
	accelerator: string;
	parsed: XfwmAccelerator;
	action: XfwmAction;
}
const compile = (map: Readonly<Record<string, string>>): Binding[] =>
	Object.entries(map).flatMap(([accelerator, action]) => {
		if (!isXfwmAction(action)) return [];
		const parsed = parseXfwmAccelerator(accelerator);
		return parsed ? [{ accelerator, parsed, action }] : [];
	});
let active: Readonly<Record<string, string>> = xfwmDefaultShortcuts;
try {
	const saved = JSON.parse(globalThis.localStorage?.getItem(cacheKey) ?? 'null') as unknown;
	if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
		const entries = Object.entries(saved as Record<string, unknown>).filter(
			(entry): entry is [string, string] => typeof entry[1] === 'string' && isXfwmAction(entry[1])
		);
		if (entries.length) active = Object.freeze(Object.fromEntries(entries));
	}
} catch {
	/* without storage the defaults apply until the session answers */
}
let bindings = compile(active);
const listeners = new Set<() => void>();

// the bindings in effect: accelerator to action
export const xfwmShortcuts = (): Readonly<Record<string, string>> => active;

// the provider's tree from the native channel (xfwmBridge.ts): MAP is
// accelerator to action, already chosen between custom and default
export const setXfwmShortcuts = (map: Readonly<Record<string, string>>, custom = true): void => {
	const defaults: Record<string, string> = {};
	if (!custom) {
		for (const key of ['<Primary><Alt>grave', '<Primary><Alt><Shift>grave'])
			if (!(key in map)) defaults[key] = xfwmDefaultShortcuts[key];
	}
	active = Object.freeze({ ...defaults, ...map });
	bindings = compile(active);
	try {
		globalThis.localStorage?.setItem(cacheKey, JSON.stringify(active));
	} catch {
		/* the next load starts from the defaults */
	}
	for (const listener of [...listeners]) listener();
};

export const onXfwmShortcutsChanged = (listener: () => void): (() => void) => {
	listeners.add(listener);
	return () => listeners.delete(listener);
};

// the xfwm4 action EVENT triggers. The navigation keys (up_key, cancel_key
// and the rest) only act inside a keyboard move, resize or cycle, so they are
// left out here.
const modalActions: ReadonlySet<XfwmAction> = new Set(['up_key', 'down_key', 'left_key', 'right_key', 'cancel_key']);
export const xfwmActionFor = (event: KeyboardEvent): XfwmAction | null => {
	for (const binding of bindings) {
		if (modalActions.has(binding.action)) continue;
		if (matchesXfwmAccelerator(binding.parsed, event)) return binding.action;
	}
	return null;
};
// the navigation action of EVENT inside a keyboard move, resize or cycle
export const xfwmModalActionFor = (event: KeyboardEvent, held?: Pick<XfwmAccelerator, 'alt' | 'ctrl' | 'meta' | 'shift'>): XfwmAction | null => {
	for (const binding of bindings) {
		if (!modalActions.has(binding.action)) continue;
		if (matchesXfwmAccelerator(binding.parsed, event)) return binding.action;
		if (held && matchesXfwmAccelerator({
			...binding.parsed,
			alt: binding.parsed.alt || held.alt,
			ctrl: binding.parsed.ctrl || held.ctrl,
			meta: binding.parsed.meta || held.meta,
			shift: binding.parsed.shift || held.shift,
		}, event)) return binding.action;
	}
	return null;
};
// the accelerators bound to ACTION, for the cycle window's own key handling
export const xfwmAcceleratorsOf = (action: XfwmAction): XfwmAccelerator[] =>
	bindings.filter((binding) => binding.action === action).map((binding) => binding.parsed);
