// Optional sound path from xfce-notify-daemon.c and xfce-notification.c,
// xfce4-notifyd 9031cd94. The wasm notifyd builds without libcanberra.
// The native adapter uses guest sound theme files and the page audio player.

import type { FileSystem } from '../../vgtk/platform/types.ts';

export interface NotificationSound {
	file?: string;
	name?: string;
}

const safeName = (name: string): boolean => /^[A-Za-z0-9_.+-]+$/.test(name) && name !== '.' && name !== '..';

interface ThemeInfo {
	inherits: string[];
	directories: string[];
}

function parseTheme(text: string): ThemeInfo {
	const sections = new Map<string, Map<string, string>>();
	let section: Map<string, string> | undefined;
	for (const line of text.split(/\r?\n/)) {
		const value = line.trim();
		if (!value || value.startsWith('#')) continue;
		if (value.startsWith('[') && value.endsWith(']')) {
			section = new Map();
			sections.set(value.slice(1, -1), section);
		} else {
			const index = value.indexOf('=');
			if (index > 0) section?.set(value.slice(0, index).trim(), value.slice(index + 1).trim());
		}
	}
	const theme = sections.get('Sound Theme');
	const directories = (theme?.get('Directories') ?? 'stereo').split(',').map(s => s.trim())
		.filter(s => s.split('/').every(safeName))
		.filter(s => ['stereo', undefined].includes(sections.get(s)?.get('OutputProfile')));
	return { inherits: (theme?.get('Inherits') ?? '').split(',').map(s => s.trim()).filter(safeName), directories };
}

export async function resolveNotificationSound(
	fs: FileSystem, env: Readonly<Record<string, string>>, sound: NotificationSound, theme: string,
): Promise<string | undefined> {
	async function exists(path: string): Promise<boolean> {
		try { return !(await fs.stat(path)).directory; }
		catch { return false; }
	}
	if (sound.file?.startsWith('/')) return await exists(sound.file) ? sound.file : undefined;
	if (!sound.name || !safeName(sound.name)) return undefined;

	// The event-name fallback removes suffixes after the last dash.
	const names = [sound.name];
	while (names.at(-1)!.includes('-')) names.push(names.at(-1)!.slice(0, names.at(-1)!.lastIndexOf('-')));
	const home = env.XDG_DATA_HOME || (env.HOME ? env.HOME + '/.local/share' : '');
	const roots = [home, ...(env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':')]
		.filter(path => path.startsWith('/')).map(path => path.replace(/\/+$/, '') + '/sounds');
	const checked = new Set<string>();
	const disabled = Symbol('disabled');
	type Result = string | typeof disabled | undefined;

	async function lookup(name: string): Promise<Result> {
		if (!safeName(name) || checked.has(name)) return undefined;
		checked.add(name);
		let info: ThemeInfo = { inherits: [], directories: ['stereo'] };
		for (const root of roots) {
			try {
				info = parseTheme(new TextDecoder().decode(await fs.readFile(root + '/' + name + '/index.theme')));
				break;
			} catch {}
		}
		for (const event of names) for (const root of roots) {
			for (const directory of [...info.directories, '']) {
				const base = root + '/' + name + (directory ? '/' + directory : '') + '/' + event;
				if (await exists(base + '.disabled')) return disabled;
				for (const ext of ['.oga', '.ogg', '.wav']) if (await exists(base + ext)) return base + ext;
			}
		}
		for (const inherited of info.inherits) {
			const found = await lookup(inherited);
			if (found) return found;
		}
		return undefined;
	}
	for (const name of [theme, 'freedesktop']) {
		const found = await lookup(name);
		if (found === disabled) return undefined;
		if (found) return found;
	}
	// Unthemed event fallback, as specified by the sound theme spec.
	for (const event of names) for (const root of roots) {
		const base = root + '/' + event;
		if (await exists(base + '.disabled')) return undefined;
		for (const ext of ['.oga', '.ogg', '.wav']) if (await exists(base + ext)) return base + ext;
	}
	return undefined;
}
