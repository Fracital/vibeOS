// xfdesktop-application.c, 37729c47: main_entries, check_bool_option,
// handle_option. GApplication's help output and the session client's
// option group are handled by the CLI transport.
export type ActionName = 'quit' | 'reload' | 'next' | 'menu' | 'arrange' | 'debug';
export interface RemoteAction {
	name: ActionName;
	argument?: boolean;
}

// main_entries without --version, for invocations that reach a running
// instance. ENABLE_X11 is absent, so there is no --disable-wm-check.
const entries: Readonly<Record<string, string>> = {
	Q: 'quit', R: 'reload', N: 'next', M: 'menu', W: 'windowlist',
	A: 'arrange', e: 'enable-debug', d: 'disable-debug',
};
// xfdesktop_application_init main_entries
const localEntries: Readonly<Record<string, string>> = { V: 'version', ...entries };

function parseOptions(argv: readonly string[], table: Readonly<Record<string, string>>): ReadonlyMap<string, boolean> {
	const longOptions = new Set(Object.values(table));
	const options = new Map<string, boolean>();
	for (const arg of argv.slice(1)) {
		if (arg === '--') break;
		if (arg.startsWith('--') && longOptions.has(arg.slice(2))) {
			options.set(arg.slice(2), true);
		} else if (arg.startsWith('-') && !arg.startsWith('--') && arg.length > 1) {
			for (const key of arg.slice(1)) {
				const option = table[key];
				if (!option) throw Error('Unknown xfdesktop option -' + key);
				options.set(option, true);
			}
		} else if (arg.startsWith('-')) {
			throw Error('Unknown xfdesktop option ' + arg);
		}
	}
	return options;
}

export function parseRemoteOptions(argv: readonly string[]): ReadonlyMap<string, boolean> {
	return parseOptions(argv, entries);
}

/** The GVariantDict g_application_run builds from main_entries. */
export function parseLocalOptions(argv: readonly string[]): ReadonlyMap<string, boolean> {
	return parseOptions(argv, localEntries);
}

// xfdesktop-application.c check_bool_option
export function checkBoolOption(options: ReadonlyMap<string, unknown>, name: string, fallback: boolean): boolean {
	const value = options.get(name);
	return typeof value === 'boolean' ? value : fallback;
}

// Order is upstream's action priority, not argv order.
const optionsToActions: readonly [string, ActionName, boolean?][] = [
	['quit', 'quit'], ['reload', 'reload'], ['next', 'next'],
	['menu', 'menu', true], ['windowlist', 'menu', false],
	['arrange', 'arrange'], ['enable-debug', 'debug', true],
	['disable-debug', 'debug', false],
];

// xfdesktop-application.c handle_option, as the action it would activate.
// XfdesktopApplication.handleOption activates it; application.ts uses this
// to answer CommandLine without a running application object.
export function handleOption(options: ReadonlyMap<string, unknown>): RemoteAction | undefined {
	for (const [option, name, argument] of optionsToActions) {
		if (checkBoolOption(options, option, false)) {
			return argument === undefined ? { name } : { name, argument };
		}
	}
}
