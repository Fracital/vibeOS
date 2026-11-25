// xfdesktop src/xfdesktop-file-utils.c, 37729c473382ac6bd406b5e0742d7558060e7d43.
// Copyright(c) 2006,2024 Brian Tarricone, <brian@tarricone.org>
// Copyright(c) 2010-2011 Jannis Pohlmann, <jannis@xfce.org>
// SPDX-License-Identifier: GPL-2.0-or-later
// Partial port: file naming, URI lists, and file manager D-Bus method bodies.
// Deferred: GIO MIME hierarchy adapter, UI dialogs, executable and template creation,
// desktop-entry creation, async error presentation, and kernel mutation fallback.
export interface FileInfo {
	name: string;
	mimeType?: string;
	executable?: boolean;
}

export function isDesktopFile(info: FileInfo): boolean {
	return info.mimeType === 'application/x-desktop' && !info.name.endsWith('.directory');
}

export function fileIsExecutable(
	info: FileInfo,
	contentTypeIsA: (type: string, parent: string) => boolean,
): boolean {
	let canExecute = false;
	if (info.executable && info.mimeType) {
		canExecute = contentTypeIsA(info.mimeType, 'application/x-executable')
			|| contentTypeIsA(info.mimeType, 'application/x-shellscript');
	}
	return canExecute || isDesktopFile(info);
}

function basename(path: string): string {
	return path.slice(path.lastIndexOf('/') + 1);
}

function parentPath(path: string): string {
	const slash = path.lastIndexOf('/');
	return slash === 0 ? '/' : path.slice(0, slash);
}

function childPath(folder: string, name: string): string {
	return folder.endsWith('/') ? folder + name : folder + '/' + name;
}

export async function nextNewFileName(
	file: string,
	exists: (path: string) => Promise<boolean>,
): Promise<string> {
	const folder = parentPath(file);
	const filename = basename(file);
	let fileNameSize = filename.length;
	let count = 0;
	let newName = filename;
	const dot = filename.lastIndexOf('.');
	const extension = dot <= 0 ? '' : filename.slice(dot);
	fileNameSize -= extension.length;
	while (true) {
		const newFile = childPath(folder, newName);
		if (!await exists(newFile)) return newFile;
		newName = filename.slice(0, fileNameSize) + ' ' + ++count + extension;
	}
}

export function fileListFromString(value: string): string[] {
	return value.split(/\r?\n/).filter((line) => !line.startsWith('#')).map((line) => line.trim()).filter(Boolean);
}

export function fileUri(file: string): string {
	if (!file.startsWith('/')) {
		if (/^[a-z][a-z0-9+.-]*:/i.test(file)) return file;
		throw new TypeError('Expected an absolute file path or URI');
	}
	return 'file://' + file.split('/').map((part) => encodeURIComponent(part).replace(/[!'()*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase())).join('/');
}

export function fileListToString(files: readonly string[], prefix = '', formatForText = false): string {
	return prefix + files.map((file) => formatForText ? file : fileUri(file)).join('\n');
}

export function fileListToUriArray(files: readonly string[]): string[] {
	return files.map(fileUri);
}

// Structural subset of the documented vgtk Bus service.
interface Bus {
	call(destination: string, path: string, interfaceName: string, method: string, signature: string, args: unknown[]): Promise<unknown[]>;
}

interface Launcher {
	openUri(uri: string): Promise<void>;
}

const FILE_MANAGER = 'org.xfce.FileManager';
const FILE_MANAGER_PATH = '/org/xfce/FileManager';
const TRASH = 'org.xfce.Trash';
const FDO_FILE_MANAGER = 'org.freedesktop.FileManager1';
const FDO_FILE_MANAGER_PATH = '/org/freedesktop/FileManager1';

export type DragAction = 'move' | 'copy' | 'link';

export class XfdesktopFileUtils {
	constructor(
		private readonly bus: Bus,
		private readonly launcher: Launcher,
		private readonly displayName: string,
	) {}

	private startupId(eventTime: number): string {
		return '_TIME' + eventTime;
	}

	private async callFileManager(method: string, signature: string, args: unknown[]): Promise<void> {
		await this.bus.call(FILE_MANAGER, FILE_MANAGER_PATH, FILE_MANAGER, method, signature, args);
	}

	private async callTrash(method: string, signature: string, args: unknown[]): Promise<void> {
		await this.bus.call(FILE_MANAGER, FILE_MANAGER_PATH, TRASH, method, signature, args);
	}

	private async openFoldersFallback(uris: string[]): Promise<void> {
		let firstError: unknown;
		for (const uri of uris) {
			try {
				await this.launcher.openUri(uri);
			} catch (error) {
				if (firstError === undefined) firstError = error;
			}
		}
		if (firstError !== undefined) throw firstError;
	}

	async openFolders(files: readonly string[], eventTime: number): Promise<void> {
		const uris = fileListToUriArray(files);
		if (!uris.length) return;
		try {
			await this.bus.call(FDO_FILE_MANAGER, FDO_FILE_MANAGER_PATH, FDO_FILE_MANAGER, 'ShowFolders', 'ass', [uris, this.startupId(eventTime)]);
		} catch (error) {
			try {
				await this.openFoldersFallback(uris);
			} catch {
				throw error;
			}
		}
	}

	async renameFile(file: string, eventTime: number): Promise<void> {
		await this.callFileManager('RenameFile', 'sss', [fileUri(file), this.displayName, this.startupId(eventTime)]);
	}

	async unlinkFiles(files: readonly string[], eventTime: number): Promise<void> {
		if (!files.length) return;
		await this.callFileManager('UnlinkFiles', 'sasss', ['', fileListToUriArray(files), this.displayName, this.startupId(eventTime)]);
	}

	async trashFiles(files: readonly string[], eventTime: number): Promise<void> {
		if (!files.length) return;
		await this.callTrash('MoveToTrash', 'asss', [fileListToUriArray(files), this.displayName, this.startupId(eventTime)]);
	}

	async displayTrash(eventTime: number): Promise<void> {
		await this.callTrash('DisplayTrash', 'ss', [this.displayName, this.startupId(eventTime)]);
	}

	async emptyTrash(eventTime: number): Promise<void> {
		await this.callTrash('EmptyTrash', 'ss', [this.displayName, this.startupId(eventTime)]);
	}

	async launch(file: string, eventTime: number): Promise<void> {
		await this.callFileManager('LaunchFiles', 'sasss', [parentPath(file), [fileUri(file)], this.displayName, this.startupId(eventTime)]);
	}

	async execute(file: string, workingDirectory: string, files: readonly string[], eventTime: number): Promise<void> {
		await this.callFileManager('Execute', 'ssasss', [workingDirectory, fileUri(file), fileListToUriArray(files), this.displayName, this.startupId(eventTime)]);
	}

	async showPropertiesDialog(files: readonly string[], eventTime: number): Promise<void> {
		if (files.length === 1) {
			await this.callFileManager('DisplayFileProperties', 'sss', [fileUri(files[0]), this.displayName, this.startupId(eventTime)]);
		} else if (files.length > 1) {
			await this.bus.call(FDO_FILE_MANAGER, FDO_FILE_MANAGER_PATH, FDO_FILE_MANAGER, 'ShowItemProperties', 'ass', [fileListToUriArray(files), this.startupId(eventTime)]);
		}
	}

	async displayAppChooserDialog(file: string, open: boolean, eventTime: number): Promise<void> {
		await this.callFileManager('DisplayApplicationChooserDialog', 'sbbss', [fileUri(file), open, !open, this.displayName, this.startupId(eventTime)]);
	}

	async transferFiles(action: DragAction, sourceFiles: readonly string[], targetFiles: readonly string[], eventTime: number): Promise<void> {
		if (!sourceFiles.length || !targetFiles.length) return;
		const sourceUris = fileListToUriArray(sourceFiles);
		const targetUris = fileListToUriArray(targetFiles);
		const startupId = this.startupId(eventTime);
		switch (action) {
			case 'move':
				await this.callFileManager('MoveInto', 'sassss', ['', sourceUris, targetUris[0], this.displayName, startupId]);
				break;
			case 'copy':
				await this.callFileManager('CopyTo', 'sasasss', ['', sourceUris, targetUris, this.displayName, startupId]);
				break;
			case 'link':
				await this.callFileManager('LinkInto', 'sassss', ['', sourceUris, targetUris[0], this.displayName, startupId]);
				break;
		}
	}
}

export function buildTransferFileLists(
	action: DragAction,
	sourceIcons: readonly (string | null)[],
	destIcon: string,
): { sourceFiles: string[]; destFiles: string[] } {
	const sourceFiles: string[] = [];
	const destFiles: string[] = [];
	switch (action) {
		case 'move':
		case 'link':
			destFiles.push(destIcon);
			for (const sourceFile of sourceIcons) {
				if (sourceFile !== null) sourceFiles.push(sourceFile);
			}
			break;
		case 'copy':
			for (const sourceFile of sourceIcons) {
				if (sourceFile !== null) {
					const name = basename(sourceFile);
					if (name) {
						destFiles.push(childPath(destIcon, name));
						sourceFiles.push(sourceFile);
					}
				}
			}
			break;
	}
	return { sourceFiles, destFiles };
}
