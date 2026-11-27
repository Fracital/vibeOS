// xfdesktop-application.c, 37729c47: main_entries, check_bool_option,
// handle_option. GApplication's version/help and session options are
// handled by the CLI transport, not this remote action dispatcher.
export type ActionName = 'quit' | 'reload' | 'next' | 'menu' | 'arrange' | 'debug';
export interface RemoteAction {
	name: ActionName;
	argument?: boolean;
}

const entries: Readonly<Record<string, string>> = {
	Q: 'quit', R: 'reload', N: 'next', M: 'menu', W: 'windowlist',
	A: 'arrange', e: 'enable-debug', d: 'disable-debug',
};
const longOptions = new Set(Object.values(entries));

export function parseRemoteOptions(argv: readonly string[]): ReadonlyMap<string, boolean> {
	const options = new Map<string, boolean>();
	for (const arg of argv.slice(1)) {
		if (arg === '--') break;
		if (arg.startsWith('--') && longOptions.has(arg.slice(2))) {
			options.set(arg.slice(2), true);
		} else if (arg.startsWith('-') && !arg.startsWith('--') && arg.length > 1) {
			for (const key of arg.slice(1)) {
				const option = entries[key];
				if (!option) throw Error('Unknown xfdesktop option -' + key);
				options.set(option, true);
			}
		} else if (arg.startsWith('-')) {
			throw Error('Unknown xfdesktop option ' + arg);
		}
	}
	return options;
}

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

export function handleOption(options: ReadonlyMap<string, unknown>): RemoteAction | undefined {
	for (const [option, name, argument] of optionsToActions) {
		if (checkBoolOption(options, option, false)) {
			return argument === undefined ? { name } : { name, argument };
		}
	}
}
