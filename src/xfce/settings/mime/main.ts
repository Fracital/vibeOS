// xfce4-settings/dialogs/mime-settings/main.c
// Default Applications dialog worker: reads and persists helpers.rc and mimeapps.list.
import type { NativePortContext, NativePortHandle, NativePortHost } from '../../../vgtk/platform';
import { ini } from '../../../vgtk/platform/guestIcons';
import { HelperDatabase, categories, updateHelperPreference, type Category } from './xfce-mime-helper';

export interface MimeHelperOption {
	id: string;
	name: string;
	icon?: string;
}

export interface MimeCategoryState {
	category: Category;
	selected: string;
	options: MimeHelperOption[];
}

export interface MimeAssociationRow {
	mimeType: string;
	handler: string;
}

const fallbackHelpers: Record<Category, MimeHelperOption[]> = {
	WebBrowser: [{ id: 'vibeos-browser', name: 'Web Browser', icon: 'web-browser' }],
	MailReader: [{ id: 'none', name: 'None', icon: 'internet-mail' }],
	FileManager: [{ id: 'thunar', name: 'Thunar', icon: 'org.xfce.thunar' }],
	TerminalEmulator: [{ id: 'xfce4-terminal', name: 'Xfce Terminal', icon: 'org.xfce.terminal' }],
	TextEditor: [
		{ id: 'mousepad', name: 'Mousepad', icon: 'org.xfce.mousepad' },
		{ id: 'vscode', name: 'Visual Studio Code', icon: 'com.visualstudio.code' },
	],
	ImageViewer: [{ id: 'vibeos-browser', name: 'Web Browser', icon: 'image-x-generic' }],
	AudioPlayer: [{ id: 'none', name: 'None', icon: 'audio-x-generic' }],
	VideoPlayer: [{ id: 'none', name: 'None', icon: 'video-x-generic' }],
};

export async function main(host: NativePortHost, context: NativePortContext): Promise<NativePortHandle> {
	const { fs, env } = context.services;
	const home = env.HOME || '/home/user';
	const configHome = env.XDG_CONFIG_HOME || home + '/.config';
	const helpersRcPath = configHome + '/xfce4/helpers.rc';
	const mimeappsPath = configHome + '/mimeapps.list';
	const db = new HelperDatabase(fs, env);

	const readText = async (path: string): Promise<string> => {
		try {
			return new TextDecoder().decode(await fs.readFile(path));
		} catch {
			return '';
		}
	};

	const loadState = async (): Promise<{ categories: MimeCategoryState[]; associations: MimeAssociationRow[] }> => {
		const [rcText, mimeText] = await Promise.all([readText(helpersRcPath), readText(mimeappsPath)]);
		const rcMap = ini('[helpers]\n' + rcText).get('helpers');
		const catStates = await Promise.all(categories.map(async category => {
			const configured = rcMap?.get(category);
			const [found, defaultHelper] = await Promise.all([
				db.getAll(category),
				configured ? Promise.resolve(undefined) : db.getDefault(category),
			]);
			const options: MimeHelperOption[] = found.length
				? found.map(h => ({ id: h.id, name: h.name, ...(h.icon ? { icon: h.icon } : {}) }))
				: [...fallbackHelpers[category]];
			let selected = configured || defaultHelper?.id || options[0]?.id || 'none';
			if (selected === 'Thunar' && options.some(o => o.id === 'thunar')) selected = 'thunar';
			if (!options.some(o => o.id === selected) && selected !== 'none') {
				options.unshift({ id: selected, name: selected });
			}
			return { category, selected, options } satisfies MimeCategoryState;
		}));
		const mimeGroups = ini(mimeText);
		const defaults = mimeGroups.get('Default Applications');
		const associations: MimeAssociationRow[] = [];
		if (defaults) {
			for (const [mimeType, handler] of defaults) {
				associations.push({ mimeType, handler: handler.replace(/;$/, '') });
			}
		}
		associations.sort((a, b) => a.mimeType.localeCompare(b.mimeType));
		return { categories: catStates, associations };
	};

	const publish = async (): Promise<void> => {
		const state = await loadState();
		context.send('state', state as unknown as Record<string, unknown>);
	};

	await host.openView({ title: 'Default Applications', width: 480, height: 440 });

	return {
		async receive({ type, payload }) {
			try {
				if (type === 'ready') {
					await publish();
				} else if (type === 'set-helper' && payload && typeof payload === 'object') {
					const { category, id } = payload as { category?: Category; id?: string };
					if (!category || !categories.includes(category)) return;
					const existing = await readText(helpersRcPath);
					const next = updateHelperPreference(existing, category, id && id !== 'none' ? id : undefined);
					await fs.mkdir(configHome + '/xfce4', true).catch(() => {});
					await fs.writeFile(helpersRcPath, new TextEncoder().encode(next));
					await publish();
				} else if (type === 'help') {
					await context.services.launcher.openUri('https://docs.xfce.org/xfce/xfce4-settings/preferred-apps');
				}
			} catch (error) {
				context.send('error', String(error));
			}
		},
		dispose() {},
	};
}
