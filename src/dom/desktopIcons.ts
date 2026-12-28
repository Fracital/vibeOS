// Desktop file-icon model follows xfdesktop's file icon manager.
// It reads the same persistent guest filesystem as the vibeOS File Manager.
import { getKernel } from './kernel';
import * as fs from './fsPromises';
import {
	guestClipboardGet,
	guestClipboardSet,
	guestClipboardPaste,
	guestClipboardRemapPath,
	guestTransferPaths,
} from './guestClipboard';
import { isGuestDrag, guestDragEffect, dropGuestFiles } from './guestDrag';
import { isInsideTrash, moveToTrash } from './trash';
import type { DesktopAPI } from './types';
import { assetUrl } from './types';
import type { DesktopEntry } from './desktopEntry';
import { desktopEntryFromText } from './desktopEntry';
import { entryIcon, iconSrcset, launchEntry, setIconImage } from './appRegistry';
import {
	openFilePropertiesDialog,
	openLauncherEditorDialog,
	openWithDialog,
} from './xfceLauncherDialog';
import { xfconf } from './xfconf';
import './desktopIcons.css';

const desktopDirectory = '/home/user/Desktop';
const homeDirectory = '/home/user';
const placementsKey = 'vibeos.desktop.icon-positions.v1';

const WINDOWS_EDITION_FOLDERS: readonly { folder: string; presetKey: string; icon: string }[] = [
	{ folder: 'Windows 1.01', presetKey: 'vibedos-win101', icon: '/icons/windows-real/win31/progman.png' },
	{ folder: 'Windows 2.03', presetKey: 'vibedos-win203', icon: '/icons/windows-real/win31/progman.png' },
	{ folder: 'Windows 3.0', presetKey: 'vibedos-win30', icon: '/icons/windows-real/win31/progman.png' },
	{ folder: 'Windows 3.1', presetKey: 'vibedos-win31', icon: '/icons/windows-real/win31/progman.png' },
	{ folder: 'Windows 95', presetKey: 'vibedos-win95', icon: '/icons/vm-os/win95.png' },
	{ folder: 'Windows 98', presetKey: 'vibedos-win98', icon: '/icons/vm-os/win95.png' },
	{ folder: 'Windows ME', presetKey: 'vibedos-winme', icon: '/icons/vm-os/win95.png' },
	{ folder: 'Windows NT 3.1', presetKey: 'vibedos-winnt31', icon: '/icons/windows-real/win31/computer.png' },
	{ folder: 'Windows NT 3.51', presetKey: 'vibedos-winnt35', icon: '/icons/windows-real/win31/computer.png' },
	{ folder: 'Windows NT 4.0', presetKey: 'vibedos-winnt4', icon: '/icons/vm-os/win95.png' },
	{ folder: 'Windows 2000', presetKey: 'vibedos-win2k', icon: '/icons/vm-os/winxp.png' },
	{ folder: 'Windows 2000 SMP', presetKey: 'vibedos-win2k-smp', icon: '/icons/vm-os/winxp.png' },
	{ folder: 'Windows XP', presetKey: 'vibedos-winxp', icon: '/icons/windows-real/winxp/computer.png' },
	{ folder: 'Windows XP x64', presetKey: 'vibedos-winxp-x64', icon: '/icons/windows-real/winxp/computer.png' },
	{ folder: 'Windows Vista', presetKey: 'vibedos-tinyvista', icon: '/icons/windows-real/win7-aero/start-orb-normal.png' },
	{ folder: 'Windows 7', presetKey: 'vibedos-tiny7', icon: '/icons/windows-real/win7-aero/start-orb-normal.png' },
	{ folder: 'Windows 8.1', presetKey: 'vibedos-tiny81', icon: '/icons/windows-real/win81/computer.png' },
	{ folder: 'Windows 10', presetKey: 'vibedos-tiny10', icon: '/icons/windows-real/win10/computer.png' },
	{ folder: 'Windows 11', presetKey: 'vibedos-tiny11', icon: '/icons/windows-real/win11/computer.png' },
	{ folder: 'Windows CE 3.0', presetKey: 'vibedos-wince3', icon: '/icons/vm-os/wince.png' },
	{ folder: 'Windows CE 4.20', presetKey: 'vibedos-wince420', icon: '/icons/vm-os/wince.png' },
	{ folder: 'Windows CE 5.00', presetKey: 'vibedos-wince500', icon: '/icons/vm-os/wince.png' },
	{ folder: 'Windows CE 6.00', presetKey: 'vibedos-wince600', icon: '/icons/vm-os/wince.png' },
	{ folder: 'Windows Embedded Compact 7', presetKey: 'vibedos-wince700', icon: '/icons/vm-os/wince.png' },
	{ folder: 'Windows Embedded Compact 2013', presetKey: 'vibedos-wince800', icon: '/icons/vm-os/wince.png' },
];

const VIBEDOS_SUITE_LAUNCHERS: readonly { file: string; name: string; exec: string; icon: string }[] = [
	{ file: 'vibeBox.desktop', name: 'vibeBox', exec: 'vibeos-open emulator', icon: '/icons/vm-os/winxp.png' },
	{ file: 'vibeDOS.desktop', name: 'vibeDOS', exec: 'vibeos-open vibedos', icon: '/tango/apps/32/utilities-terminal.png' },
	{ file: 'vibeDOS Java 8.desktop', name: 'vibeDOS Java 8', exec: 'vibeos-open vibedos-java', icon: '/tango/apps/32/utilities-terminal.png' },
	{ file: 'Roblox Player.desktop', name: 'Roblox Player', exec: 'vibeos-open roblox-player', icon: '/icons/roblox-player.png' },
	{ file: 'Roblox Studio.desktop', name: 'Roblox Studio', exec: 'vibeos-open roblox-studio', icon: '/icons/roblox-studio.png' },
	{ file: 'Roblox (Web).desktop', name: 'Roblox (Web)', exec: 'vibeos-open game-roblox', icon: '/icons/games/roblox-web.png' },
	{ file: 'DOOM.desktop', name: 'DOOM', exec: 'vibeos-open game-doom-win32', icon: '/tango/categories/32/applications-games.png' },
	{ file: 'Minecraft 1.12.2.desktop', name: 'Minecraft 1.12.2', exec: 'vibeos-open game-minecraft-1122', icon: '/tango/categories/32/applications-games.png' },
	{ file: 'Minecraft Launcher.desktop', name: 'Minecraft Launcher', exec: 'vibeos-open game-minecraft-launcher', icon: '/tango/categories/32/applications-games.png' },
	{ file: 'Serial Experiments Lain.desktop', name: 'Serial Experiments Lain', exec: 'vibeos-open game-lain-psx', icon: '/icons/games/lain-psx.png' },
	{ file: 'Terminal.desktop', name: 'Terminal', exec: 'vibeos-open terminal', icon: '/tango/apps/32/utilities-terminal.png' },
	{ file: 'vibeBrowser.desktop', name: 'vibeBrowser', exec: 'vibeos-open browser', icon: '/tango/apps/32/internet-web-browser.png' },
	{ file: 'Supermium.desktop', name: 'Supermium', exec: 'vibeos-open supermium', icon: '/tango/apps/32/internet-web-browser.png' },
	{ file: 'Microsoft Edge.desktop', name: 'Microsoft Edge', exec: 'vibeos-open msedge', icon: '/tango/apps/32/internet-web-browser.png' },
	{ file: 'File Manager.desktop', name: 'File Manager', exec: 'vibeos-open file-manager', icon: '/tango/apps/32/system-file-manager.png' },
	{ file: 'Text Editor.desktop', name: 'Text Editor', exec: 'vibeos-open text-editor', icon: '/tango/apps/32/accessories-text-editor.png' },
	{ file: 'Calculator.desktop', name: 'Calculator', exec: 'vibeos-open win2k-calc', icon: '/icons/windows-real/winxp/calc.png' },
	{ file: 'Notepad.desktop', name: 'Notepad', exec: 'vibeos-open win2k-notepad', icon: '/icons/windows-real/winxp/notepad.png' },
	{ file: 'Paint.desktop', name: 'Paint', exec: 'vibeos-open winxp-mspaint', icon: '/icons/windows-real/winxp/mspaint.png' },
	{ file: 'WordPad.desktop', name: 'WordPad', exec: 'vibeos-open winxp-wordpad', icon: '/icons/windows-real/winxp/wordpad.png' },
	{ file: 'Windows Explorer.desktop', name: 'Windows Explorer', exec: 'vibeos-open winxp-explorer', icon: '/icons/windows-real/winxp/explorer.png' },
	{ file: 'Task Manager.desktop', name: 'Task Manager', exec: 'vibeos-open win2k-taskmgr', icon: '/icons/windows-real/winxp/taskmgr.png' },
	{ file: 'Registry Editor.desktop', name: 'Registry Editor', exec: 'vibeos-open win2k-regedit', icon: '/icons/windows-real/winxp/regedit.png' },
	{ file: 'Command Prompt.desktop', name: 'Command Prompt', exec: 'vibeos-open winxp-cmd', icon: '/icons/windows-real/winxp/cmd.png' },
	{ file: 'Visual Studio Code.desktop', name: 'Visual Studio Code', exec: 'vibeos-open vscode', icon: '/electron-apps/vscode/icon.png' },
	{ file: 'Claude.desktop', name: 'Claude', exec: 'vibeos-open claude', icon: '/electron-apps/claude/icon.png' },
	{ file: 'Cursor.desktop', name: 'Cursor', exec: 'vibeos-open cursor', icon: '/electron-apps/cursor/icon.png' },
	{ file: 'Antigravity 2.0.desktop', name: 'Antigravity 2.0', exec: 'vibeos-open antigravity', icon: '/electron-apps/antigravity/icon.png' },
	{ file: 'OpenCode.desktop', name: 'OpenCode', exec: 'vibeos-open opencode', icon: '/tango/apps/32/utilities-terminal.png' },
	{ file: 'Vesktop.desktop', name: 'Vesktop', exec: 'vibeos-open vesktop', icon: '/tango/apps/32/internet-web-browser.png' },
	{ file: 'Program Manager.desktop', name: 'Program Manager', exec: 'vibeos-open win32-progman', icon: '/icons/windows-real/win31/progman.png' },
	{ file: 'ReactOS.desktop', name: 'ReactOS', exec: 'vibeos-open reactos-desktop', icon: '/icons/vm-os/reactos.png' },
	{ file: 'Portable Windows Catalog.desktop', name: 'Portable Windows Catalog', exec: 'vibeos-open portable-windows-catalog', icon: '/tango/categories/32/applications-system.png' },
	{ file: 'WASM App Manager.desktop', name: 'WASM App Manager', exec: 'vibeos-open wasm-app-manager', icon: '/tango/categories/32/applications-system.png' },
	{ file: 'Minesweeper.desktop', name: 'Minesweeper', exec: 'vibeos-open win2k-winmine', icon: '/tango/categories/32/applications-games.png' },
	{ file: 'Solitaire.desktop', name: 'Solitaire', exec: 'vibeos-open win2k-sol', icon: '/tango/categories/32/applications-games.png' },
	{ file: 'FreeCell.desktop', name: 'FreeCell', exec: 'vibeos-open win2k-freecell', icon: '/tango/categories/32/applications-games.png' },
	{ file: 'Spider Solitaire.desktop', name: 'Spider Solitaire', exec: 'vibeos-open winxp-spider', icon: '/tango/categories/32/applications-games.png' },
	{ file: 'Hearts.desktop', name: 'Hearts', exec: 'vibeos-open winxp-mshearts', icon: '/tango/categories/32/applications-games.png' },
	{ file: '3D Pinball.desktop', name: '3D Pinball', exec: 'vibeos-open winxp-pinball', icon: '/tango/categories/32/applications-games.png' },
	{ file: 'SkiFree.desktop', name: 'SkiFree', exec: 'vibeos-open vapp-skifree', icon: '/tango/categories/32/applications-games.png' },
	{ file: 'Blender 2.04.desktop', name: 'Blender 2.04', exec: 'vibeos-open vapp-blender-204', icon: '/tango/categories/32/applications-graphics.png' },
	{ file: 'COMMAND.COM.desktop', name: 'COMMAND.COM', exec: 'vibeos-open vapp-dos-command', icon: '/tango/apps/32/utilities-terminal.png' },
	{ file: 'GIMP 2.0.desktop', name: 'GIMP 2.0', exec: 'vibeos-open vapp-gimp', icon: '/tango/categories/32/applications-graphics.png' },
	{ file: 'Audacity.desktop', name: 'Audacity', exec: 'vibeos-open vapp-audacity', icon: '/tango/categories/32/applications-multimedia.png' },
	{ file: 'Cave Story.desktop', name: 'Cave Story', exec: 'vibeos-open vapp-cavestory', icon: '/tango/categories/32/applications-games.png' },
	{ file: 'VLC Media Player.desktop', name: 'VLC Media Player', exec: 'vibeos-open vapp-vlc', icon: '/tango/categories/32/applications-multimedia.png' },
	{ file: 'Winamp.desktop', name: 'Winamp', exec: 'vibeos-open vapp-winamp', icon: '/tango/categories/32/applications-multimedia.png' },
	{ file: 'Notepad++.desktop', name: 'Notepad++', exec: 'vibeos-open vapp-notepadpp', icon: '/tango/apps/32/accessories-text-editor.png' },
	{ file: 'Dev-C++.desktop', name: 'Dev-C++', exec: 'vibeos-open vapp-dev-cpp', icon: '/tango/categories/32/applications-development.png' },
	{ file: 'WinRAR.desktop', name: 'WinRAR', exec: 'vibeos-open vapp-winrar', icon: '/tango/mimetypes/32/package-x-generic.png' },
	{ file: 'Everything Search.desktop', name: 'Everything Search', exec: 'vibeos-open vapp-everything', icon: '/tango/actions/32/system-search.png' },
	{ file: 'Foxit Reader.desktop', name: 'Foxit Reader', exec: 'vibeos-open vapp-foxit', icon: '/tango/mimetypes/32/text-x-generic.png' },
	{ file: 'IDA Free.desktop', name: 'IDA Free', exec: 'vibeos-open vapp-idafree', icon: '/tango/categories/32/applications-development.png' },
	{ file: 'NetHack.desktop', name: 'NetHack', exec: 'vibeos-open vapp-nethack', icon: '/tango/categories/32/applications-games.png' },
	{ file: 'Freeciv.desktop', name: 'Freeciv', exec: 'vibeos-open vapp-freeciv', icon: '/tango/categories/32/applications-games.png' },
	{ file: 'XaoS.desktop', name: 'XaoS', exec: 'vibeos-open vapp-xaos', icon: '/tango/categories/32/applications-graphics.png' },
	{ file: 'RetroZilla.desktop', name: 'RetroZilla', exec: 'vibeos-open vapp-retrozilla', icon: '/tango/apps/32/internet-web-browser.png' },
];

const desktopFileBody = (name: string, exec: string, icon: string): string =>
	`[Desktop Entry]\nType=Application\nVersion=1.0\nName=${name}\nExec=${exec}\nIcon=${icon}\nTerminal=false\n`;

let desktopSuiteSeeded = false;

const seedDesktopSuiteOnce = async (kernel: Awaited<ReturnType<typeof getKernel>>): Promise<void> => {
	if (desktopSuiteSeeded) return;
	desktopSuiteSeeded = true;
	const enc = new TextEncoder();
	const writeIfMissing = async (path: string, content: string): Promise<void> => {
		try {
			if (await kernel.fs.exists(path)) {
				const prev = new TextDecoder().decode(await fs.readFile(path));
				if (prev === content) return;
				const hasStaleIcon =
					prev.includes('/tango/apps/32/applications-') ||
					prev.includes('/tango/apps/32/system-software-install.png') ||
					prev.includes('/icons/games/doom.png') ||
					prev.includes('/icons/windows-real/win2k/') ||
					prev.includes('/icons/windows-real/win95/') ||
					prev.includes('/icons/windows-real/win98/') ||
					prev.includes('/icons/windows-real/winme/') ||
					prev.includes('/icons/windows-real/winnt4/');
				if (!hasStaleIcon) return;
			}
			await fs.writeFile(path, enc.encode(content));
		} catch {}
	};
	try {
		await kernel.fs.mkdir(desktopDirectory, { recursive: true });
	} catch {}
	for (const ed of WINDOWS_EDITION_FOLDERS) {
		const dir = `${desktopDirectory}/${ed.folder}`;
		try {
			if (!(await kernel.fs.exists(dir))) await kernel.fs.mkdir(dir, { recursive: true });
			await writeIfMissing(
				`${dir}/${ed.folder}.desktop`,
				desktopFileBody(ed.folder, `vibeos-open emulator ${ed.presetKey}`, ed.icon)
			);
			await writeIfMissing(
				`${dir}/Roblox Player.desktop`,
				desktopFileBody('Roblox Player', 'vibeos-open roblox-player', '/icons/roblox-player.png')
			);
			await writeIfMissing(
				`${dir}/Roblox Studio.desktop`,
				desktopFileBody('Roblox Studio', 'vibeos-open roblox-studio', '/icons/roblox-studio.png')
			);
		} catch {}
	}
	for (const app of VIBEDOS_SUITE_LAUNCHERS) {
		await writeIfMissing(
			`${desktopDirectory}/${app.file}`,
			desktopFileBody(app.name, app.exec, app.icon)
		);
	}
};

interface DesktopIconEntry {
	name: string;
	path: string;
	directory: boolean;
	size: number;
	modified: number;
	isHome?: boolean;
	desktopEntry?: DesktopEntry | null;
}

interface Placement {
	column: number;
	row: number;
}

export interface DesktopIconOptions {
	host: HTMLElement;
	api?: DesktopAPI;
	openFileManager(path: string): void;
	openFile?(path: string): void;
}

export interface DesktopIconController {
	refresh(): Promise<void>;
	destroy(): void;
}

const validName = (value: string): boolean =>
	value.length > 0 &&
	value.length <= 255 &&
	value !== '.' &&
	value !== '..' &&
	value === value.trim() &&
	!/[/\\\u0000-\u001f\u007f]/.test(value);

const loadPlacements = (): Record<string, Placement> => {
	try {
		const raw = JSON.parse(localStorage.getItem(placementsKey) || '{}') as unknown;
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
		const result: Record<string, Placement> = {};
		for (const [name, location] of Object.entries(raw)) {
			if (!validName(name) || !location || typeof location !== 'object') continue;
			const value = location as Record<string, unknown>;
			if (
				Number.isInteger(value.column) &&
				Number.isInteger(value.row) &&
				Number(value.column) >= 0 &&
				Number(value.column) < 100 &&
				Number(value.row) >= 0 &&
				Number(value.row) < 100
			)
				result[name] = { column: Number(value.column), row: Number(value.row) };
		}
		return result;
	} catch {
		return {};
	}
};

const applyDesktopEntryIcon = (img: HTMLImageElement, entry: DesktopIconEntry, iconSize = 48): void => {
	if (entry.isHome) {
		img.src = assetUrl('/tango/places/32/user-home.png');
		return;
	}
	const icon = entry.desktopEntry?.icon?.trim();
	if (icon) {
		if (/^(?:https?:|data:|blob:)/i.test(icon)) {
			img.src = icon;
			return;
		}
		if (icon.startsWith('/')) {
			img.src = assetUrl(icon);
			return;
		}
		const resolved = entryIcon(icon);
		const srcset = iconSrcset(resolved);
		if (srcset) {
			img.sizes = `${iconSize}px`;
			img.srcset = srcset;
		}
		setIconImage(img, icon);
		return;
	}
	img.src = iconFor(entry);
};

const iconFor = (entry: DesktopIconEntry): string =>
	assetUrl(
		entry.directory
			? '/tango/places/32/folder.png'
			: entry.name.endsWith('.desktop')
				? '/tango/mimetypes/32/application-x-executable.png'
				: /\.(txt|md|json|js|mjs|ts|css|html|xml|yml|yaml|sh|log)$/i.test(entry.name)
					? '/tango/mimetypes/32/text-x-generic.png'
					: '/tango/mimetypes/32/package-x-generic.png'
	);

const readableSize = (size: number): string =>
	size < 1024
		? size + ' B'
		: size < 1048576
			? (size / 1024).toFixed(1) + ' KiB'
			: (size / 1048576).toFixed(1) + ' MiB';

// Desktop and File Manager share guest paths through guestClipboard. Browser
// clipboard contents and real host files are never modified by these actions.
export const mountDesktopIcons = (options: DesktopIconOptions): DesktopIconController => {
	const layer = document.createElement('div');
	layer.className = 'vo-desktop-icons';
	layer.setAttribute('aria-label', 'Desktop files');
	layer.setAttribute('role', 'group');
	options.host.append(layer);
	let disposed = false;
	let generation = 0;
	let pendingRefresh: Promise<void> = Promise.resolve();
	let entries: DesktopIconEntry[] = [];
	let selected: string | null = null;
	let selectedPaths = new Set<string>();
	let selectionAnchor: string | null = null;
	let mutations = 0;
	let activePointerDrags = 0;
	let deferredDraw = false;
	let menu: HTMLElement | null = null;
	let dialog: HTMLElement | null = null;
	let placements = loadPlacements();
	let unsubscribe = () => {};

	const dismissMenu = (): void => {
		menu?.remove();
		menu = null;
	};
	const dismissDialog = (): void => {
		dialog?.remove();
		dialog = null;
	};
	const notify = (): void => {
		window.dispatchEvent(new Event('vibeos:files-changed'));
	};
	const reportError = (error: unknown): void => {
		const message = error instanceof Error ? error.message : String(error);
		window.alert('Desktop file operation failed: ' + message);
	};
	const operation = async (action: () => Promise<void>): Promise<void> => {
		mutations++;
		try {
			await action();
			notify();
		} catch (error) {
			reportError(error);
		} finally {
			mutations--;
			await refresh();
		}
	};
	const pasteInto = async (directory: string): Promise<void> => {
		const copied = guestClipboardGet();
		if (!copied) throw Error('Guest clipboard is empty');
		await guestClipboardPaste(directory);
	};
	const guestDropOver = (event: DragEvent, target: HTMLElement): void => {
		if (!isGuestDrag(event)) return;
		event.preventDefault();
		event.stopPropagation();
		if (event.dataTransfer) event.dataTransfer.dropEffect = guestDragEffect(event);
		target.classList.add('vo-desktop-icon-drop-target');
	};
	const guestDrop = (event: DragEvent, target: HTMLElement, directory: string): void => {
		target.classList.remove('vo-desktop-icon-drop-target');
		if (!isGuestDrag(event)) return;
		event.preventDefault();
		event.stopPropagation();
		void operation(async () => {
			await dropGuestFiles(event, directory);
		});
	};
	// The desktop grid uses captured pointer events. Crossing into a File
	// Manager window transfers files instead of changing saved grid positions.
	const fileManagerDropTarget = (x: number, y: number): { target: HTMLElement; directory: string } | null => {
		const element = document.elementFromPoint(x, y);
		const manager = element?.closest<HTMLElement>('.vo-files');
		if (!manager || !element) return null;
		const row = element.closest<HTMLElement>('.vo-files-row');
		let target: HTMLElement;
		let directory: string | undefined;
		if (row) {
			if (row.dataset.directory !== 'true') return null;
			target = row;
			directory = row.dataset.path;
		} else {
			const place = element.closest<HTMLElement>('.vo-files-place');
			const listing = element.closest<HTMLElement>('.vo-files-list');
			if (place) {
				target = place;
				directory = place.dataset.path;
			} else if (listing) {
				target = listing;
				directory = manager.querySelector<HTMLInputElement>('.vo-files-address')?.value;
			} else return null;
		}
		if (!directory || !directory.startsWith('/') || isInsideTrash(directory)) return null;
		return { target, directory };
	};
	const pickName = (message: string, name: string): string | null => {
		const value = window.prompt(message, name);
		if (value === null) return null;
		if (!validName(value)) throw Error('Choose a valid file name without slashes or control characters');
		return value;
	};
	const updateSelection = (paths: Iterable<string>, lead: string | null, anchor = lead): void => {
		selectedPaths = new Set(paths);
		selected = lead && selectedPaths.has(lead) ? lead : ([...selectedPaths][0] ?? null);
		selectionAnchor = anchor;
		for (const button of layer.querySelectorAll<HTMLButtonElement>('.vo-desktop-icon')) {
			const active = selectedPaths.has(button.dataset.path ?? '');
			button.classList.toggle('vo-selected', active);
			button.setAttribute('aria-selected', String(active));
		}
	};
	const select = (path: string, additive = false, range = false): void => {
		if (range) {
			const paths = entries.map((entry) => entry.path);
			const start = paths.indexOf(selectionAnchor ?? selected ?? path);
			const end = paths.indexOf(path);
			if (start >= 0 && end >= 0) {
				const next = additive ? new Set(selectedPaths) : new Set<string>();
				for (const value of paths.slice(Math.min(start, end), Math.max(start, end) + 1)) next.add(value);
				updateSelection(next, path, selectionAnchor ?? paths[start]);
				return;
			}
		}
		if (additive) {
			const next = new Set(selectedPaths);
			if (next.has(path)) next.delete(path);
			else next.add(path);
			updateSelection(next, next.has(path) ? path : ([...next][0] ?? null), path);
			return;
		}
		updateSelection([path], path);
	};
	const selectedEntries = (): DesktopIconEntry[] => entries.filter((entry) => selectedPaths.has(entry.path));
	const mutableSelectedPaths = (): string[] =>
		selectedEntries()
			.filter((entry) => !entry.isHome)
			.map((entry) => entry.path);
	const copySelection = (cut: boolean): void => {
		const paths = mutableSelectedPaths();
		if (paths.length) guestClipboardSet({ path: paths[0], paths, cut });
	};
	const showProperties = async (entry: DesktopIconEntry): Promise<void> => {
		if (options.api) {
			await openFilePropertiesDialog(options.api, entry.path, () => void refresh());
			return;
		}
		const info = await fs.stat(entry.path);
		if (disposed) return;
		dismissDialog();
		const overlay = document.createElement('div');
		overlay.className = 'vo-desktop-icon-dialog';
		overlay.addEventListener('click', (event) => {
			if (event.target === overlay) dismissDialog();
		});
		const panel = document.createElement('section');
		panel.className = 'vo-desktop-icon-properties';
		panel.setAttribute('role', 'dialog');
		panel.setAttribute('aria-label', 'Properties of ' + entry.name);
		const title = document.createElement('h3');
		title.textContent = 'Properties';
		panel.append(title);
		for (const [label, value] of [
			['Name', entry.name],
			['Location', entry.path],
			['Type', info.isDirectory() ? 'Folder' : 'File'],
			['Size', readableSize(info.size)],
			['Modified', Number.isFinite(info.mtimeMs) ? new Date(info.mtimeMs).toLocaleString() : 'Unknown'],
		]) {
			const line = document.createElement('p');
			const caption = document.createElement('strong');
			caption.textContent = label + ': ';
			line.append(caption, document.createTextNode(value));
			panel.append(line);
		}
		const close = document.createElement('button');
		close.type = 'button';
		close.textContent = 'Close';
		close.addEventListener('click', dismissDialog);
		panel.append(close);
		overlay.append(panel);
		overlay.addEventListener('keydown', (event) => {
			if (event.key === 'Escape') dismissDialog();
		});
		options.host.append(overlay);
		dialog = overlay;
		close.focus();
	};
	const showSelectionProperties = async (entry: DesktopIconEntry): Promise<void> => {
		const files = selectedEntries();
		if (files.length <= 1) return showProperties(entry);
		if (disposed) return;
		dismissDialog();
		const overlay = document.createElement('div');
		overlay.className = 'vo-desktop-icon-dialog';
		overlay.addEventListener('click', (event) => {
			if (event.target === overlay) dismissDialog();
		});
		overlay.addEventListener('keydown', (event) => {
			if (event.key === 'Escape') dismissDialog();
		});
		const panel = document.createElement('section');
		panel.className = 'vo-desktop-icon-properties';
		panel.setAttribute('role', 'dialog');
		panel.setAttribute('aria-label', 'Properties of selected desktop files');
		const title = document.createElement('h3');
		title.textContent = 'Properties';
		panel.append(title);
		for (const [label, value] of [
			['Selected items', String(files.length)],
			['Files', String(files.filter((file) => !file.directory).length)],
			['Folders', String(files.filter((file) => file.directory).length)],
			['Size of selected files', readableSize(files.reduce((sum, file) => sum + file.size, 0))],
			['Location', desktopDirectory],
		]) {
			const line = document.createElement('p');
			const caption = document.createElement('strong');
			caption.textContent = label + ': ';
			line.append(caption, document.createTextNode(value));
			panel.append(line);
		}
		const close = document.createElement('button');
		close.type = 'button';
		close.textContent = 'Close';
		close.addEventListener('click', dismissDialog);
		panel.append(close);
		overlay.append(panel);
		options.host.append(overlay);
		dialog = overlay;
		close.focus();
	};
	const openFile = async (entry: DesktopIconEntry): Promise<void> => {
		if (entry.directory) {
			options.openFileManager(entry.path);
			return;
		}
		if (entry.desktopEntry) {
			await launchEntry(entry.desktopEntry);
			return;
		}
		if (options.openFile) {
			options.openFile(entry.path);
			return;
		}
		const info = await fs.stat(entry.path);
		if (info.size > 1048576) {
			await showProperties(entry);
			return;
		}
		const bytes = await fs.readFile(entry.path);
		if (bytes.some((byte) => byte === 0)) {
			await showProperties(entry);
			return;
		}
		if (disposed) return;
		dismissDialog();
		const overlay = document.createElement('div');
		overlay.className = 'vo-desktop-icon-dialog';
		const panel = document.createElement('section');
		panel.className = 'vo-desktop-icon-preview';
		panel.setAttribute('role', 'dialog');
		panel.setAttribute('aria-label', entry.name);
		const title = document.createElement('h3');
		title.textContent = entry.name;
		const content = document.createElement('pre');
		content.textContent = new TextDecoder().decode(bytes);
		const close = document.createElement('button');
		close.type = 'button';
		close.textContent = 'Close';
		close.addEventListener('click', dismissDialog);
		panel.append(title, content, close);
		overlay.append(panel);
		options.host.append(overlay);
		dialog = overlay;
		close.focus();
	};
	const renameEntry = async (entry: DesktopIconEntry): Promise<void> => {
		if (entry.isHome) return;
		const name = pickName('Rename file or folder', entry.name);
		if (!name || name === entry.name) return;
		const destination = desktopDirectory + '/' + name;
		if (await (await getKernel()).fs.exists(destination)) throw Error('Already exists: ' + name);
		await fs.rename(entry.path, destination);
		guestClipboardRemapPath(entry.path, destination);
		if (placements[entry.name]) {
			placements[name] = placements[entry.name];
			delete placements[entry.name];
			persistPlacements();
		}
	};
	const trashSelection = async (): Promise<void> => {
		const paths = mutableSelectedPaths();
		if (!paths.length) return;
		let count = 0;
		try {
			for (const path of paths) {
				await moveToTrash(path);
				guestClipboardRemapPath(path, null);
				count++;
			}
		} finally {
			if (count) {
				for (const path of paths.slice(0, count)) selectedPaths.delete(path);
				selected = [...selectedPaths][0] ?? null;
				selectionAnchor = selected;
			}
		}
	};
	const permanentlyDeleteSelection = async (): Promise<void> => {
		const paths = mutableSelectedPaths();
		if (!paths.length) return;
		const title =
			paths.length === 1 ? paths[0].slice(paths[0].lastIndexOf('/') + 1) : paths.length + ' selected items';
		if (!window.confirm('Permanently delete ' + title + '? This cannot be undone.')) return;
		let count = 0;
		try {
			for (const path of paths) {
				await fs.rm(path, { recursive: true });
				guestClipboardRemapPath(path, null);
				count++;
			}
		} finally {
			if (count) {
				for (const path of paths.slice(0, count)) selectedPaths.delete(path);
				selected = [...selectedPaths][0] ?? null;
				selectionAnchor = selected;
			}
		}
	};
	const showMenu = (entry: DesktopIconEntry, x: number, y: number): void => {
		dismissMenu();
		const popup = document.createElement('nav');
		popup.className = 'vo-desktop-icon-menu';
		popup.setAttribute('role', 'menu');
		const multiple = selectedPaths.size > 1;
		popup.setAttribute('aria-label', multiple ? 'Selected desktop files actions' : entry.name + ' actions');
		const add = (label: string, callback: () => void | Promise<void>, destructive = false): void => {
			const button = document.createElement('button');
			button.type = 'button';
			button.textContent = label;
			button.setAttribute('role', 'menuitem');
			if (destructive) button.classList.add('vo-desktop-icon-danger');
			button.addEventListener('click', (event) => {
				event.stopPropagation();
				dismissMenu();
				try {
					void Promise.resolve(callback()).catch(reportError);
				} catch (error) {
					reportError(error);
				}
			});
			popup.append(button);
		};
		if (!multiple) add('Open', () => openFile(entry));
		if (!multiple && !entry.directory && options.api)
			add('Open With...', () => openWithDialog(options.api!, entry.path));
		if (!multiple && !entry.directory && entry.name.endsWith('.desktop') && options.api)
			add('Edit Launcher...', () =>
				void openLauncherEditorDialog({
					api: options.api!,
					mode: 'edit',
					filePath: entry.path,
					onSaved: () => void refresh(),
				})
			);
		if (!multiple && entry.directory) add('Open in New Window', () => options.openFileManager(entry.path));
		if (!entry.isHome) {
			add('Cut', () => copySelection(true));
			add('Copy', () => copySelection(false));
		}
		if (!multiple && guestClipboardGet() && entry.directory)
			add('Paste Into Folder', () =>
				operation(async () => {
					await pasteInto(entry.path);
				})
			);
		if (guestClipboardGet())
			add('Paste on Desktop', () =>
				operation(async () => {
					await pasteInto(desktopDirectory);
				})
			);
		if (!multiple && !entry.isHome) add('Rename...', () => operation(() => renameEntry(entry)));
		if (!entry.isHome) {
			add('Move to Trash', () => operation(trashSelection));
			add('Delete Permanently', () => operation(permanentlyDeleteSelection), true);
		}
		add('Properties...', () => showSelectionProperties(entry));
		options.host.append(popup);
		menu = popup;
		popup.style.left = Math.max(0, Math.min(x, window.innerWidth - popup.offsetWidth - 3)) + 'px';
		popup.style.top = Math.max(0, Math.min(y, window.innerHeight - popup.offsetHeight - 3)) + 'px';
		popup.querySelector('button')?.focus();
	};
	const persistPlacements = (): void => {
		try {
			localStorage.setItem(placementsKey, JSON.stringify(placements));
		} catch {}
	};
	const iconMetrics = (): { iconSize: number; cellWidth: number; cellHeight: number; pitchX: number; pitchY: number } => {
		const rawSize = xfconf.getProperty('xfdesktop', '/desktop-icons/icon-size');
		const iconSize = Math.max(16, Math.min(128, Number.isFinite(rawSize) ? Math.round(rawSize) : 48));
		const cellWidth = Math.max(76, iconSize + 44);
		const cellHeight = Math.max(76, iconSize + 52);
		return {
			iconSize,
			cellWidth,
			cellHeight,
			pitchX: cellWidth + 4,
			pitchY: cellHeight + 6,
		};
	};
	const draw = (): void => {
		if (disposed) return;
		// Replacing pointer-captured buttons during a live drag releases their
		// capture and drops the user's file before it reaches another window.
		if (activePointerDrags > 0) {
			deferredDraw = true;
			return;
		}
		deferredDraw = false;
		dismissMenu();
		const { iconSize, cellWidth, cellHeight, pitchX, pitchY } = iconMetrics();
		layer.style.setProperty('--vo-desktop-icon-size', `${iconSize}px`);
		options.host.style.setProperty('--vo-desktop-icon-size', `${iconSize}px`);
		const icons: HTMLElement[] = [];
		const layerStyle = getComputedStyle(layer);
		const padTop = parseFloat(layerStyle.paddingTop) || 0;
		const padBottom = parseFloat(layerStyle.paddingBottom) || 0;
		const padLeft = parseFloat(layerStyle.paddingLeft) || 0;
		const padRight = parseFloat(layerStyle.paddingRight) || 0;
		const panelHeight = parseFloat(layerStyle.getPropertyValue('--vo-panel-height')) || 26;
		const hostHeight = options.host.clientHeight || window.innerHeight;
		const rawHeight = layer.clientHeight > 0 ? layer.clientHeight : Math.max(0, hostHeight - panelHeight);
		const hostWidth = options.host.clientWidth || window.innerWidth;
		const rawWidth = layer.clientWidth > 0 ? layer.clientWidth : hostWidth;
		const availW = Math.max(cellWidth, rawWidth - padLeft - padRight);
		const availH = Math.max(cellHeight, rawHeight - padTop - padBottom);
		const columns = Math.max(1, Math.floor(availW / pitchX));
		const maxRows = Math.max(1, Math.floor(availH / pitchY));
		const rows = maxRows;
		const occupied = new Set<string>();
		const slot = (column: number, row: number): string => column + ':' + row;
		let next = 0;
		for (const entry of entries) {
			const button = document.createElement('button');
			button.type = 'button';
			button.className = 'vo-desktop-icon';
			button.style.width = `${cellWidth}px`;
			button.style.height = `${cellHeight}px`;
			button.dataset.path = entry.path;
			button.dataset.name = entry.name;
			const displayName = entry.desktopEntry?.name || entry.name;
			button.title = entry.desktopEntry?.comment
				? `${displayName} (${entry.desktopEntry.comment})`
				: displayName;
			button.setAttribute('aria-selected', String(selectedPaths.has(entry.path)));
			if (selectedPaths.has(entry.path)) button.classList.add('vo-selected');
			const img = document.createElement('img');
			img.style.width = `${iconSize}px`;
			img.style.height = `${iconSize}px`;
			applyDesktopEntryIcon(img, entry, iconSize);
			img.alt = '';
			const title = document.createElement('span');
			title.textContent = displayName;
			button.append(img, title);
			const saved = placements[entry.name];
			let column = saved?.column ?? -1;
			let row = saved?.row ?? -1;
			if (column >= 0 && row >= maxRows) row = maxRows - 1;
			if (column >= columns && row >= 0) column = columns - 1;
			if (column < 0 || row < 0 || occupied.has(slot(column, row))) {
				while (occupied.has(slot(Math.floor(next / maxRows), next % maxRows))) next++;
				column = Math.floor(next / maxRows);
				row = next % maxRows;
				next++;
			}
			occupied.add(slot(column, row));
			button.style.left = column * pitchX + 'px';
			button.style.top = row * pitchY + 'px';
			let ignoreDragClick = false;
			button.addEventListener('click', (event) => {
				event.stopPropagation();
				if (ignoreDragClick) {
					ignoreDragClick = false;
					return;
				}
				select(entry.path, event.ctrlKey || event.metaKey, event.shiftKey);
			});
			button.addEventListener('dblclick', (event) => {
				event.stopPropagation();
				void openFile(entry).catch(reportError);
			});
			button.addEventListener('contextmenu', (event) => {
				event.preventDefault();
				event.stopPropagation();
				if (!selectedPaths.has(entry.path)) select(entry.path);
				showMenu(entry, event.clientX, event.clientY);
			});
			if (entry.directory) {
				button.addEventListener('dragover', (event) => guestDropOver(event, button));
				button.addEventListener('dragleave', (event) => {
					if (!(event.relatedTarget instanceof Node) || !button.contains(event.relatedTarget))
						button.classList.remove('vo-desktop-icon-drop-target');
				});
				button.addEventListener('drop', (event) => guestDrop(event, button, entry.path));
			}
			button.addEventListener('pointerdown', (event) => {
				if (event.button !== 0) return;
				activePointerDrags++;
				const startX = event.clientX;
				const startY = event.clientY;
				const originalX = column * pitchX;
				const originalY = row * pitchY;
				const group =
					selectedPaths.size > 1 && selectedPaths.has(entry.path)
						? [...layer.querySelectorAll<HTMLButtonElement>('.vo-desktop-icon')]
								.filter((icon) => selectedPaths.has(icon.dataset.path ?? ''))
								.map((icon) => ({
									icon,
									name: icon.dataset.name ?? icon.title,
									column: Math.round(icon.offsetLeft / pitchX),
									row: Math.round(icon.offsetTop / pitchY),
								}))
						: [];
				let dragging = false;
				let hoveredDropTarget: HTMLElement | null = null;
				const showDropTarget = (current: PointerEvent): void => {
					const next = fileManagerDropTarget(current.clientX, current.clientY)?.target ?? null;
					if (hoveredDropTarget === next) return;
					hoveredDropTarget?.classList.remove('vo-desktop-transfer-hover');
					hoveredDropTarget = next;
					next?.classList.add('vo-desktop-transfer-hover');
				};
				const move = (current: PointerEvent): void => {
					if (current.pointerId !== event.pointerId) return;
					const dx = current.clientX - startX;
					const dy = current.clientY - startY;
					if (!dragging && Math.hypot(dx, dy) < 6) return;
					dragging = true;
					showDropTarget(current);
					if (group.length) {
						for (const member of group) {
							member.icon.classList.add('vo-desktop-icon-dragging');
							member.icon.style.left =
								Math.max(0, Math.min(member.column * pitchX + dx, layer.clientWidth - cellWidth)) + 'px';
							member.icon.style.top =
								Math.max(0, Math.min(member.row * pitchY + dy, layer.clientHeight - cellHeight)) + 'px';
						}
					} else {
						button.classList.add('vo-desktop-icon-dragging');
						button.style.left = Math.max(0, Math.min(originalX + dx, layer.clientWidth - cellWidth)) + 'px';
						button.style.top = Math.max(0, Math.min(originalY + dy, layer.clientHeight - cellHeight)) + 'px';
					}
				};
				const end = (current: PointerEvent): void => {
					if (current.pointerId !== event.pointerId) return;
					activePointerDrags = Math.max(0, activePointerDrags - 1);
					button.removeEventListener('pointermove', move);
					button.removeEventListener('pointerup', end);
					button.removeEventListener('pointercancel', end);
					button.removeEventListener('lostpointercapture', end);
					if (button.hasPointerCapture(event.pointerId)) button.releasePointerCapture(event.pointerId);
					const transfer =
						dragging && current.type !== 'pointercancel'
							? fileManagerDropTarget(current.clientX, current.clientY)
							: null;
					const overWindow =
						document.elementFromPoint(current.clientX, current.clientY)?.closest('.vo-window') !== null;
					hoveredDropTarget?.classList.remove('vo-desktop-transfer-hover');
					if (transfer) {
						const paths = group.length
							? group.map((member) => member.icon.dataset.path).filter((path): path is string => !!path)
							: [entry.path];
						void operation(async () => {
							await guestTransferPaths(paths, transfer.directory, !(current.ctrlKey || current.metaKey));
						});
					} else if (dragging && current.type !== 'pointercancel' && !overWindow) {
						if (group.length) {
							const dx = Math.round(button.offsetLeft / pitchX) - column;
							const dy = Math.round(button.offsetTop / pitchY) - row;
							const otherSlots = new Set(
								[...layer.querySelectorAll<HTMLButtonElement>('.vo-desktop-icon')]
									.filter((icon) => !selectedPaths.has(icon.dataset.path ?? ''))
									.map((icon) =>
										slot(Math.round(icon.offsetLeft / pitchX), Math.round(icon.offsetTop / pitchY))
									)
							);
							const destinations = group.map((member) => ({
								name: member.name,
								column: member.column + dx,
								row: member.row + dy,
							}));
							if (
								destinations.every(
									(target) =>
										target.column >= 0 &&
										target.column < columns &&
										target.row >= 0 &&
										target.row < rows &&
										!otherSlots.has(slot(target.column, target.row))
								)
							) {
								for (const target of destinations)
									placements[target.name] = { column: target.column, row: target.row };
								persistPlacements();
							}
						} else {
							placements[entry.name] = {
								column: Math.max(0, Math.min(columns - 1, Math.round(button.offsetLeft / pitchX))),
								row: Math.max(0, Math.min(rows - 1, Math.round(button.offsetTop / pitchY))),
							};
							persistPlacements();
							select(entry.path);
						}
					}
					if (dragging || deferredDraw) {
						ignoreDragClick = true;
						draw();
					}
				};
				button.setPointerCapture(event.pointerId);
				button.addEventListener('pointermove', move);
				button.addEventListener('pointerup', end);
				button.addEventListener('pointercancel', end);
				button.addEventListener('lostpointercapture', end);
			});
			button.addEventListener('keydown', (event) => {
				if ((event.ctrlKey || event.metaKey) && !event.altKey) {
					const key = event.key.toLowerCase();
					if (['a', 'i', 'c', 'x', 'v'].includes(key)) {
						event.preventDefault();
						if (key === 'a') {
							if (event.shiftKey) updateSelection([], null);
							else
								updateSelection(
									entries.map((item) => item.path),
									entry.path
								);
						} else if (key === 'i') {
							const inverse = entries.map((item) => item.path).filter((path) => !selectedPaths.has(path));
							updateSelection(inverse, inverse[0] ?? null);
						} else if (key === 'c' || key === 'x') copySelection(key === 'x');
						else if (key === 'v') void operation(() => pasteInto(desktopDirectory));
						return;
					}
				}
				if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
					event.preventDefault();
					const index = entries.findIndex((item) => item.path === entry.path);
					const columns = Math.max(1, Math.floor(Math.max(80, layer.clientWidth) / pitchX));
					const direction =
						event.key === 'ArrowUp'
							? -columns
							: event.key === 'ArrowDown'
								? columns
								: event.key === 'ArrowLeft'
									? -1
									: 1;
					const next =
						event.key === 'Home'
							? 0
							: event.key === 'End'
								? entries.length - 1
								: Math.max(0, Math.min(entries.length - 1, index + direction));
					const destination = entries[next]?.path;
					if (destination) {
						if (!event.ctrlKey && !event.metaKey) select(destination, false, event.shiftKey);
						layer.querySelectorAll<HTMLButtonElement>('.vo-desktop-icon').forEach((icon) => {
							if (icon.dataset.path === destination) icon.focus({ preventScroll: false });
						});
					}
					return;
				}
				if (event.key === 'Delete') {
					event.preventDefault();
					if (!selectedPaths.has(entry.path)) select(entry.path);
					void operation(event.shiftKey ? permanentlyDeleteSelection : trashSelection);
					return;
				}
				if (event.key === 'F2') {
					event.preventDefault();
					if (selectedPaths.size <= 1) void operation(() => renameEntry(entry));
					return;
				}
				if (event.key === 'Enter') {
					event.preventDefault();
					void openFile(entry).catch(reportError);
				}
				if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
					event.preventDefault();
					event.stopPropagation();
					if (!selectedPaths.has(entry.path)) select(entry.path);
					const rect = button.getBoundingClientRect();
					showMenu(entry, rect.left, rect.bottom);
				}
			});
			icons.push(button);
		}
		layer.replaceChildren(...icons);
	};
	const refresh = (): Promise<void> => {
		const requested = ++generation;
		const job = async (): Promise<void> => {
			try {
				const kernel = await getKernel();
				if (disposed || requested !== generation) return;
				await seedDesktopSuiteOnce(kernel);
				if (disposed || requested !== generation) return;
				const showHome = xfconf.getProperty('xfdesktop', '/desktop-icons/show-home');
				const buildEntriesWithHome = (fileEntries: DesktopIconEntry[]): DesktopIconEntry[] => {
					const sorted = fileEntries.sort((a, b) => {
						const aPinned = placements[a.name] ? 0 : 1;
						const bPinned = placements[b.name] ? 0 : 1;
						if (aPinned !== bPinned) return aPinned - bPinned;
						return a.name.localeCompare(b.name, undefined, { numeric: true });
					});
					const seenDesktopApps = new Set<string>();
					const deduped = sorted.filter((entry) => {
						const de = entry.desktopEntry;
						if (!de || entry.directory) return true;
						const target = (de.type === 'Link' ? de.url : de.exec).trim().toLowerCase().replace(/\s+/g, ' ');
						const label = de.name.trim().toLowerCase();
						if (!label || !target) return true;
						const key = `${de.type.toLowerCase()}|${label}|${target}`;
						if (seenDesktopApps.has(key)) return false;
						seenDesktopApps.add(key);
						return true;
					});
					deduped.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
					if (!showHome || deduped.some((item) => item.name === 'Home')) return deduped;
					return [
						{
							name: 'Home',
							path: homeDirectory,
							directory: true,
							size: 0,
							modified: 0,
							isHome: true,
						},
						...deduped,
					];
				};
				if (!(await kernel.fs.exists(desktopDirectory))) {
					entries = buildEntriesWithHome([]);
					draw();
					return;
				}
				const names = new Set((await kernel.fs.readdir(desktopDirectory)).filter(validName));
				const prior = new Map(entries.map((entry) => [entry.name, entry]));
				for (const previous of entries) {
					if (names.has(previous.name)) continue;
					try {
						if (await kernel.fs.exists(previous.path)) names.add(previous.name);
					} catch {}
				}
				const next = (
					await Promise.all(
						[...names].map(async (name) => {
							try {
								const path = desktopDirectory + '/' + name;
								const stat = await kernel.fs.stat(path);
								let desktopEntry: DesktopEntry | null = null;
								if (!stat.isDirectory && name.endsWith('.desktop')) {
									try {
										const bytes = await fs.readFile(path);
										const text = new TextDecoder().decode(bytes);
										desktopEntry = desktopEntryFromText(
											name,
											path,
											text,
											navigator.language || 'en'
										);
									} catch {}
								}
								return {
									name,
									path,
									directory: stat.isDirectory,
									size: stat.size,
									modified: stat.mtimeMs,
									desktopEntry,
								};
							} catch {
								return prior.get(name) ?? null;
							}
						})
					)
				).filter((item): item is DesktopIconEntry => item !== null);
				if (disposed || requested !== generation) return;
				entries = buildEntriesWithHome(next);
				selectedPaths = new Set(
					entries.filter((entry) => selectedPaths.has(entry.path)).map((entry) => entry.path)
				);
				if (!selected || !selectedPaths.has(selected)) selected = [...selectedPaths][0] ?? null;
				if (selectionAnchor && !entries.some((entry) => entry.path === selectionAnchor))
					selectionAnchor = selected;
				draw();
			} catch (error) {
				if (!disposed && requested === generation) console.warn('Desktop icons could not refresh', error);
			}
		};
		pendingRefresh = pendingRefresh.then(job, job);
		return pendingRefresh;
	};
	const onExternalChange = (): void => {
		if (mutations) return;
		void refresh();
	};
	const onFocus = (): void => {
		void refresh();
	};
	const onVisibility = (): void => {
		if (!document.hidden) void refresh();
	};
	const onPointer = (event: PointerEvent): void => {
		if (menu && !(event.target instanceof Node && menu.contains(event.target))) dismissMenu();
		if (
			(event.button === 0 || event.button === 2) &&
			event.target instanceof Element &&
			(event.target === options.host ||
				event.target.classList.contains('vo-wallpaper') ||
				event.target.classList.contains('vo-windows'))
		) {
			if (selectedPaths.size) updateSelection([], null);
		}
	};
	const isBareDesktop = (target: EventTarget | null): boolean =>
		target === layer ||
		target === options.host ||
		(target instanceof Element &&
			(target.classList.contains('vo-wallpaper') || target.classList.contains('vo-windows')));
	const onDesktopDragOver = (event: DragEvent): void => {
		if (isBareDesktop(event.target)) guestDropOver(event, layer);
	};
	const onDesktopDragLeave = (event: DragEvent): void => {
		if (!isBareDesktop(event.target)) return;
		if (!(event.relatedTarget instanceof Node) || !options.host.contains(event.relatedTarget))
			layer.classList.remove('vo-desktop-icon-drop-target');
	};
	const onDesktopDrop = (event: DragEvent): void => {
		if (isBareDesktop(event.target)) guestDrop(event, layer, desktopDirectory);
	};
	const onKey = (event: KeyboardEvent): void => {
		if (event.key !== 'Escape') return;
		if (menu) {
			dismissMenu();
			event.stopPropagation();
			event.preventDefault();
		}
		if (dialog) {
			dismissDialog();
			event.stopPropagation();
			event.preventDefault();
		}
		if (selectedPaths.size && event.target instanceof Node && layer.contains(event.target)) {
			updateSelection([], null);
			event.preventDefault();
		}
	};
	const onResize = (): void => {
		draw();
	};
	const resizeObserver =
		typeof ResizeObserver === 'function'
			? new ResizeObserver(() => {
					draw();
				})
			: null;
	resizeObserver?.observe(layer);
	resizeObserver?.observe(options.host);
	window.addEventListener('vibeos:files-changed', onExternalChange);
	window.addEventListener('focus', onFocus);
	window.addEventListener('resize', onResize);
	document.addEventListener('visibilitychange', onVisibility);
	document.addEventListener('pointerdown', onPointer);
	document.addEventListener('keydown', onKey, true);
	options.host.addEventListener('dragover', onDesktopDragOver);
	options.host.addEventListener('dragleave', onDesktopDragLeave);
	options.host.addEventListener('drop', onDesktopDrop);
	const unsubXfconf = xfconf.subscribe(
		(change) => {
			if (disposed) return;
			if (change.path === '/desktop-icons/icon-size') {
				draw();
			} else if (change.path === '/desktop-icons/show-home') {
				void refresh();
			}
		},
		{ channel: 'xfdesktop' }
	);
	void getKernel()
		.then((kernel) => {
			if (disposed) return;
			unsubscribe = kernel.fs.subscribe((event) => {
				if (mutations) return;
				if (
					event.path === desktopDirectory ||
					event.path.startsWith(desktopDirectory + '/') ||
					event.previousPath === desktopDirectory ||
					event.previousPath?.startsWith(desktopDirectory + '/')
				)
					void refresh();
			});
			void refresh();
		})
		.catch(() => {});
	return {
		refresh,
		destroy() {
			if (disposed) return;
			disposed = true;
			generation++;
			unsubscribe();
			unsubXfconf();
			dismissMenu();
			dismissDialog();
			resizeObserver?.disconnect();
			window.removeEventListener('vibeos:files-changed', onExternalChange);
			window.removeEventListener('focus', onFocus);
			window.removeEventListener('resize', onResize);
			document.removeEventListener('visibilitychange', onVisibility);
			document.removeEventListener('pointerdown', onPointer);
			document.removeEventListener('keydown', onKey, true);
			options.host.removeEventListener('dragover', onDesktopDragOver);
			options.host.removeEventListener('dragleave', onDesktopDragLeave);
			options.host.removeEventListener('drop', onDesktopDrop);
			layer.remove();
		},
	};
};

export const refreshDesktopIcons = (): void => {
	window.dispatchEvent(new Event('vibeos:files-changed'));
};
