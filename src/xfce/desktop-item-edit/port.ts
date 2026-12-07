// libxfce4ui 4.21.9, xfce-desktop-item-edit/main.c and xfce-die-utils.c,
// LGPL-2.0-or-later. Copyright (c) 2006 Benedikt Meurer <benny@xfce.org>.
// Native kernel CLI port for xfce-desktop-item-edit and exo-desktop-item-edit.
import type { NativePortDescriptor } from '../../vgtk/platform/nativePorts';
import type { NativeCliInvocation, NativeCliResult, NativeCliViewHost } from '../../vgtk/platform/cli';
import type { PlatformServices } from '../../vgtk/platform';
import type { CloneValue, ProgramMessage } from '../../vgtk/shell';
import {
	CREATE_TITLES,
	EDIT_TITLES,
	MODE_ICON_NAMES,
	desktopSuffix,
	normalizeDesktopType,
	parseArgs,
	parseDesktopFile,
	pathToUri,
	sanitizeDesktopBaseName,
	serializeDesktopFile,
	uriToPath,
	type DesktopItemData,
} from './cli';
import { createView, type EditorInitPayload } from './editor.view';

const terminating = new Set([1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16, 24, 25, 26, 27, 29, 30, 31]);

function parentDir(path: string): string {
	const idx = path.lastIndexOf('/');
	return idx <= 0 ? '/' : path.slice(0, idx);
}

function baseName(path: string): string {
	return path.slice(path.lastIndexOf('/') + 1);
}

async function pathExists(fs: PlatformServices['fs'], path: string): Promise<boolean> {
	try {
		await fs.stat(path);
		return true;
	} catch {
		return false;
	}
}

async function run(io: NativeCliInvocation, services: PlatformServices, view?: NativeCliViewHost): Promise<NativeCliResult> {
	const encoder = new TextEncoder();
	const decoder = new TextDecoder();
	let writes = Promise.resolve();
	const write = (fd: 1 | 2, text: string) => {
		if (!text) return;
		const bytes = encoder.encode(text);
		writes = writes.then(() => fd === 1 ? io.stdout(bytes) : io.stderr(bytes));
		void writes.catch(() => {});
	};

	const plan = parseArgs(io.argv);
	if (plan.kind === 'exit') {
		write(1, plan.stdout);
		write(2, plan.stderr);
		await writes;
		return { code: plan.code };
	}

	const { options } = plan;
	if (!view) {
		write(2, options.prgname + ': Failed to open display\n');
		await writes;
		return { code: 1 };
	}

	const fs = services.fs;
	const targetArg = options.target!;
	const targetPath = uriToPath(targetArg, io.cwd);
	let createNew = options.createNew;
	let requestedType = options.type;
	let originalText: string | undefined;
	let initialData: DesktopItemData;

	const targetExists = await pathExists(fs, targetPath);
	// main.c lines 224-235: smart create mode when target does not exist yet
	if (!createNew && requestedType === undefined && !targetExists) {
		if (targetPath.endsWith('.desktop')) {
			requestedType = 'Application';
			createNew = true;
		} else if (targetPath.endsWith('.directory')) {
			requestedType = 'Directory';
			createNew = true;
		}
	}

	const monitor = services.display.monitors().find(m => m.id === services.display.activeMonitor()) ?? services.display.monitors()[0];
	const scale = Math.max(1, Math.ceil(monitor?.scale ?? 1));
	const openedUrls: string[] = [];

	const resolveIconUrl = async (iconName: string): Promise<string> => {
		const trimmed = iconName.trim();
		if (!trimmed) return '';
		if (trimmed.startsWith('/')) {
			try {
				const opened = await fs.openUrl(trimmed);
				openedUrls.push(opened.releaseId);
				return opened.url;
			} catch {
				return '';
			}
		}
		try {
			const res = await services.icons.lookup(trimmed, 48, scale, { gicon: true });
			return res?.url ?? '';
		} catch {
			return '';
		}
	};

	if (createNew) {
		const mode = requestedType ?? 'Application';
		initialData = {
			type: mode,
			name: options.name ?? '',
			comment: options.comment ?? '',
			command: mode === 'Application' ? (options.command ?? '') : '',
			url: mode === 'Link' ? (options.url ?? '') : '',
			workingDirectory: '',
			icon: options.icon ?? (mode === 'Link' ? 'user-bookmarks' : ''),
			startupNotify: false,
			terminal: false,
		};
	} else {
		let bytes: Uint8Array;
		try {
			bytes = await fs.readFile(targetPath);
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			write(2, options.prgname + ': Failed to load contents from "' + targetArg + '": ' + msg + '\n');
			await writes;
			return { code: 1 };
		}
		if (bytes.length === 0) {
			write(2, options.prgname + ': The file "' + targetArg + '" contains no data\n');
			await writes;
			return { code: 1 };
		}
		originalText = decoder.decode(bytes);
		const parsed = parseDesktopFile(originalText);
		if (!parsed.hasType) {
			write(2, options.prgname + ': File "' + targetArg + '" has no type key\n');
			await writes;
			return { code: 1 };
		}
		if (!parsed.rawType || !normalizeDesktopType(parsed.rawType)) {
			write(2, options.prgname + ': Unsupported desktop file type "' + (parsed.rawType ?? '') + '"\n');
			await writes;
			return { code: 1 };
		}
		initialData = parsed.data;
		// main.c lines 387-394: fix broken non-absolute icon names with extension
		if (initialData.icon && !initialData.icon.startsWith('/')) {
			const found = await resolveIconUrl(initialData.icon);
			if (!found) {
				const dot = initialData.icon.lastIndexOf('.');
				if (dot > 0) initialData.icon = initialData.icon.slice(0, dot);
			}
		}
	}

	const resolveOutputPath = async (saved: DesktopItemData): Promise<string> => {
		if (!createNew) return targetPath;
		const suffix = desktopSuffix(saved.type);
		if (targetPath.endsWith(suffix)) return targetPath;
		try {
			const info = await fs.stat(targetPath);
			if (!info.directory) return targetPath;
			const base = sanitizeDesktopBaseName(saved.name);
			let candidate = (targetPath === '/' ? '' : targetPath) + '/' + base + suffix;
			for (let n = 0; await pathExists(fs, candidate); n++) {
				candidate = (targetPath === '/' ? '' : targetPath) + '/' + base + String(n) + suffix;
			}
			return candidate;
		} catch {
			throw Error('File location is not a regular file or directory');
		}
	};

	const saveDesktopFile = async (saved: DesktopItemData): Promise<string> => {
		const destPath = await resolveOutputPath(saved);
		const content = encoder.encode(serializeDesktopFile(saved, originalText));
		let finalPath = destPath;
		try {
			await fs.mkdir(parentDir(finalPath), true);
			await fs.writeFile(finalPath, content);
		} catch (error) {
			if (createNew) throw error;
			// main.c lines 609-656: fall back to user's XDG_DATA_HOME when editing
			// a read-only system .desktop / .directory file
			const home = io.env.HOME || '/home/user';
			const dataHome = io.env.XDG_DATA_HOME || home + '/.local/share';
			const subdir = saved.type === 'Directory' ? 'desktop-directories' : 'applications';
			const fallbackPath = dataHome + '/' + subdir + '/' + baseName(destPath);
			write(2, options.prgname + ': "' + targetArg + '" is not writeable, saving to "' + fallbackPath + '" instead.\n');
			await fs.mkdir(parentDir(fallbackPath), true);
			await fs.writeFile(fallbackPath, content);
			finalPath = fallbackPath;
		}
		if (createNew || saved.type === 'Application') {
			await services.launcher.spawnCapture(['chmod', '755', finalPath]).catch(() => {});
		}
		return finalPath;
	};

	let finish!: (result: NativeCliResult) => void;
	const done = new Promise<NativeCliResult>(resolve => { finish = resolve; });
	const off = io.onSignal(signal => { if (terminating.has(signal)) finish({ signal }); });
	const aborted = () => finish({ code: 1 });
	io.signal.addEventListener('abort', aborted, { once: true });

	const title = createNew ? CREATE_TITLES[initialData.type] : EDIT_TITLES[initialData.type];
	const windowIcon = MODE_ICON_NAMES[initialData.type];
	const windowOptions = {
		title,
		iconName: windowIcon,
		width: 420,
		height: initialData.type === 'Application' ? 375 : 260,
		resizable: true,
	};

	const handleMessage = async (message: ProgramMessage) => {
		if (message.type === 'ready') {
			const [iconUrl, newIcon, saveIcon] = await Promise.all([
				resolveIconUrl(initialData.icon),
				services.icons.lookup('document-new', 16, scale, { gicon: true }).then(r => r?.url ?? '').catch(() => ''),
				services.icons.lookup('document-save', 16, scale, { gicon: true }).then(r => r?.url ?? '').catch(() => ''),
			]);
			const initPayload: EditorInitPayload = {
				createNew,
				data: initialData,
				iconUrl,
				buttonIcons: {
					'document-new': newIcon,
					'document-save': saveIcon,
				},
			};
			view.send('init', initPayload as unknown as CloneValue);
			return;
		}
		if (message.type === 'icon-lookup' && message.payload && typeof message.payload === 'object') {
			const { id, icon } = message.payload as { id: number; icon: string };
			const url = await resolveIconUrl(icon);
			view.send('icon-resolved', { id, url });
			return;
		}
		if (message.type === 'cancel') {
			finish({ code: 1 });
			return;
		}
		if (message.type === 'save' && message.payload && typeof message.payload === 'object') {
			const saved = message.payload as unknown as DesktopItemData;
			try {
				const finalPath = await saveDesktopFile(saved);
				if (options.printSavedUri) {
					write(1, pathToUri(finalPath) + '\n');
				}
				finish({ code: 0 });
			} catch (error) {
				const msg = error instanceof Error ? error.message : String(error);
				const prefix = createNew ? 'Failed to create' : 'Failed to save';
				view.send('save-error', prefix + ' "' + targetArg + '": ' + msg);
			}
		}
	};

	try {
		await view.open(windowOptions, handleMessage, () => finish({ code: 1 }));
		const result = await done;
		await writes;
		return result;
	} finally {
		off();
		io.signal.removeEventListener('abort', aborted);
		for (const id of openedUrls) {
			try { fs.releaseUrl(id); } catch { /* ignore */ }
		}
		await view.close();
	}
}

export const port = {
	id: 'desktop-item-edit',
	replaces: ['exo-desktop-item-edit', 'xfce-desktop-item-edit'],
	busNames: [],
	startup: 'on-demand',
	instancePolicy: 'per-launch',
	view: createView,
	cli: { names: ['exo-desktop-item-edit', 'xfce-desktop-item-edit'], run },
	start() { throw Error('xfce-desktop-item-edit requires a kernel CLI invocation'); },
} satisfies NativePortDescriptor;

export default port;
