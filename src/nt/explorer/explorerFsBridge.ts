// Filesystem enumeration bridge feeding real guest directories into
// ExplorerWasmInstance (using the same DirectVfs / NtFsLike contract that
// kernel32 FindFirstFile/FindNextFile use in src/nt/x86hle/directVfs.ts).

import type { NtFsLike } from '../types';
import { DirectVfs, type DirectVfsEntry } from '../x86hle/directVfs';
import {
	EXPLORER_ACTION,
	EXPLORER_ITEM_KIND,
	type ExplorerWasmInstance,
} from './wasmExplorerLoader';

export interface ExplorerDirEntry {
	name: string;
	isDirectory: boolean;
	size: number;
}

export interface ExplorerFsSource {
	list(winPath: string): Promise<ExplorerDirEntry[] | null>;
	rename?(oldWinPath: string, newName: string): Promise<boolean>;
	remove?(winPath: string): Promise<boolean>;
}

export interface ExplorerItemProperties {
	name: string;
	fullPath: string;
	kind: number;
	isDirectory: boolean;
	size: number;
}

export interface ExplorerMountedDiskEntry {
	name: string;
	directory: boolean;
	size: number;
}

export interface ExplorerMountedDiskLike {
	listDir(relPath?: string): Promise<ExplorerMountedDiskEntry[]>;
}

export function winPathToRelPosix(winPath: string): string | null {
	const normalized = normalizeWinPath(winPath);
	if (normalized[0].toUpperCase() !== 'C') {
		return null;
	}
	const rest = normalized.slice(2).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
	return rest ? `/${rest}` : '/';
}

export function createMountedDiskSource(mount: ExplorerMountedDiskLike): ExplorerFsSource {
	return {
		async list(winPath: string): Promise<ExplorerDirEntry[] | null> {
			const rel = winPathToRelPosix(winPath);
			if (rel === null) return null;
			const entries = await mount.listDir(rel);
			return entries.map((e) => ({
				name: e.name,
				isDirectory: Boolean(e.directory),
				size: Number.isFinite(e.size) && e.size > 0 ? Math.floor(e.size) : 0,
			}));
		},
	};
}

export interface ExplorerFsBridgeOptions {
	explorer: ExplorerWasmInstance;
	source: ExplorerFsSource;
	onActivateFile?: (fullWinPath: string, name: string, size: number) => void;
}

export interface ExplorerNavResult {
	action: number;
	root: string;
	itemCount: number;
	navigationMs: number;
}

function nowMs(): number {
	return typeof performance !== 'undefined' && typeof performance.now === 'function'
		? performance.now()
		: Date.now();
}

export function normalizeWinPath(input: string): string {
	const raw = input.trim().replace(/\//g, '\\');
	if (!raw) return 'C:\\';
	const driveMatch = raw.match(/^([A-Za-z]):(.*)$/);
	const drive = driveMatch ? driveMatch[1].toUpperCase() : 'C';
	const rest = (driveMatch ? driveMatch[2] : raw).replace(/\\+/g, '\\').replace(/^\\+|\\+$/g, '');
	return rest ? `${drive}:\\${rest}` : `${drive}:\\`;
}

export function joinWinPath(base: string, child: string): string {
	const cleanBase = normalizeWinPath(base);
	const cleanChild = child.replace(/^[/\\]+|[/\\]+$/g, '');
	if (!cleanChild) return cleanBase;
	return cleanBase.endsWith('\\') ? `${cleanBase}${cleanChild}` : `${cleanBase}\\${cleanChild}`;
}

export function defaultWinToPosix(winPath: string): string {
	const normalized = normalizeWinPath(winPath);
	const drive = normalized[0].toLowerCase();
	const rest = normalized.slice(2).replace(/\\/g, '/').replace(/^\/+/, '');
	if (drive === 'c') {
		return rest ? `/drive_c/${rest}` : '/drive_c';
	}
	return rest ? `/drive_${drive}/${rest}` : `/drive_${drive}`;
}

export function createDirectVfsSource(
	fs: NtFsLike,
	winToPosix: (winPath: string) => string = defaultWinToPosix,
): ExplorerFsSource {
	const vfs = new DirectVfs(fs);
	return {
		async list(winPath: string): Promise<ExplorerDirEntry[] | null> {
			const posix = winToPosix(winPath);
			const entries: DirectVfsEntry[] | null = await vfs.list(posix);
			if (!entries) return null;
			return entries.map((e) => ({
				name: e.name,
				isDirectory: e.isDirectory,
				size: e.size,
			}));
		},
	};
}

export function sortExplorerEntries(entries: readonly ExplorerDirEntry[]): ExplorerDirEntry[] {
	return entries
		.filter((e) => e.name !== '.' && e.name !== '..' && e.name.length > 0)
		.slice()
		.sort((a, b) => {
			if (a.isDirectory !== b.isDirectory) {
				return a.isDirectory ? -1 : 1;
			}
			return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
		});
}

export class ExplorerFsBridge {
	readonly explorer: ExplorerWasmInstance;
	readonly source: ExplorerFsSource;
	private readonly onActivateFile?: (fullWinPath: string, name: string, size: number) => void;

	constructor(options: ExplorerFsBridgeOptions) {
		this.explorer = options.explorer;
		this.source = options.source;
		this.onActivateFile = options.onActivateFile;
	}

	async loadDirectory(winPath: string, updateRoot = true): Promise<ExplorerNavResult> {
		const t0 = nowMs();
		const target = normalizeWinPath(winPath);
		const raw = (await this.source.list(target)) ?? [];
		const sorted = sortExplorerEntries(raw);

		if (updateRoot) {
			this.explorer.setRoot(target);
		}
		this.explorer.clearItems();
		for (const entry of sorted) {
			this.explorer.addItem(
				entry.name,
				entry.isDirectory ? EXPLORER_ITEM_KIND.Folder : EXPLORER_ITEM_KIND.File,
				entry.size >>> 0,
			);
		}
		this.explorer.render();
		return {
			action: EXPLORER_ACTION.Navigated,
			root: this.explorer.getRoot(),
			itemCount: this.explorer.getItemCount(),
			navigationMs: Number((nowMs() - t0).toFixed(3)),
		};
	}

	private async activateIndex(idx: number): Promise<ExplorerNavResult> {
		const t0 = nowMs();
		const count = this.explorer.getItemCount();
		if (idx < 0 || idx >= count) {
			return {
				action: EXPLORER_ACTION.None,
				root: this.explorer.getRoot(),
				itemCount: count,
				navigationMs: Number((nowMs() - t0).toFixed(3)),
			};
		}
		const name = this.explorer.getItemName(idx);
		const kind = this.explorer.getItemKind(idx);
		const size = this.explorer.getItemSize(idx);
		const fullPath = joinWinPath(this.explorer.getRoot(), name);
		if (kind === EXPLORER_ITEM_KIND.Folder || kind === EXPLORER_ITEM_KIND.Drive) {
			const res = await this.loadDirectory(fullPath, true);
			return {
				...res,
				action: EXPLORER_ACTION.Navigated,
				navigationMs: Number((nowMs() - t0).toFixed(3)),
			};
		}
		this.onActivateFile?.(fullPath, name, size);
		return {
			action: EXPLORER_ACTION.Activated,
			root: this.explorer.getRoot(),
			itemCount: count,
			navigationMs: Number((nowMs() - t0).toFixed(3)),
		};
	}

	async handleClick(x: number, y: number): Promise<ExplorerNavResult> {
		const t0 = nowMs();
		const action = this.explorer.handleClick(Math.floor(x), Math.floor(y));
		if (action === EXPLORER_ACTION.Back) {
			const backRoot = this.explorer.getRoot();
			const res = await this.loadDirectory(backRoot, false);
			return {
				...res,
				action: EXPLORER_ACTION.Back,
				navigationMs: Number((nowMs() - t0).toFixed(3)),
			};
		}
		if (action === EXPLORER_ACTION.Selection || action === EXPLORER_ACTION.Scroll) {
			this.explorer.render();
		}
		return {
			action,
			root: this.explorer.getRoot(),
			itemCount: this.explorer.getItemCount(),
			navigationMs: Number((nowMs() - t0).toFixed(3)),
		};
	}

	async handleDoubleClick(x: number, y: number): Promise<ExplorerNavResult> {
		const t0 = nowMs();
		const action = this.explorer.handleDoubleClick(Math.floor(x), Math.floor(y));
		if (action === EXPLORER_ACTION.Activated) {
			return this.activateIndex(this.explorer.getLastActivatedIndex());
		}
		return {
			action,
			root: this.explorer.getRoot(),
			itemCount: this.explorer.getItemCount(),
			navigationMs: Number((nowMs() - t0).toFixed(3)),
		};
	}

	async handleKey(vk: number): Promise<ExplorerNavResult> {
		const t0 = nowMs();
		const action = this.explorer.handleKey(vk);
		if (action === EXPLORER_ACTION.Back) {
			const backRoot = this.explorer.getRoot();
			const res = await this.loadDirectory(backRoot, false);
			return {
				...res,
				action: EXPLORER_ACTION.Back,
				navigationMs: Number((nowMs() - t0).toFixed(3)),
			};
		}
		if (action === EXPLORER_ACTION.Activated) {
			return this.activateIndex(this.explorer.getLastActivatedIndex());
		}
		if (action === EXPLORER_ACTION.Selection || action === EXPLORER_ACTION.Scroll) {
			this.explorer.render();
		}
		return {
			action,
			root: this.explorer.getRoot(),
			itemCount: this.explorer.getItemCount(),
			navigationMs: Number((nowMs() - t0).toFixed(3)),
		};
	}

	handleWheel(deltaY: number): number {
		const action = this.explorer.handleWheel(deltaY);
		if (action === EXPLORER_ACTION.Scroll) {
			this.explorer.render();
		}
		return action;
	}

	handleScrollDrag(y: number): number {
		const action = this.explorer.handleScrollDrag(y);
		if (action === EXPLORER_ACTION.Scroll) {
			this.explorer.render();
		}
		return action;
	}

	async openItem(idx: number): Promise<ExplorerNavResult> {
		return this.activateIndex(idx);
	}

	async renameItem(idx: number, newName: string): Promise<boolean> {
		const clean = newName.trim();
		if (!clean || idx < 0 || idx >= this.explorer.getItemCount()) return false;
		const oldName = this.explorer.getItemName(idx);
		if (clean === oldName) return false;
		const fullPath = joinWinPath(this.explorer.getRoot(), oldName);
		if (this.source.rename) {
			const ok = await this.source.rename(fullPath, clean);
			if (!ok) return false;
		}
		const renamed = this.explorer.renameItem(idx, clean);
		if (renamed) {
			this.explorer.render();
		}
		return renamed;
	}

	async deleteItem(idx: number): Promise<boolean> {
		if (idx < 0 || idx >= this.explorer.getItemCount()) return false;
		const name = this.explorer.getItemName(idx);
		const fullPath = joinWinPath(this.explorer.getRoot(), name);
		if (this.source.remove) {
			const ok = await this.source.remove(fullPath);
			if (!ok) return false;
		}
		const removed = this.explorer.removeItem(idx);
		if (removed) {
			this.explorer.render();
		}
		return removed;
	}

	getItemProperties(idx: number): ExplorerItemProperties | null {
		if (idx < 0 || idx >= this.explorer.getItemCount()) return null;
		const name = this.explorer.getItemName(idx);
		const kind = this.explorer.getItemKind(idx);
		const size = this.explorer.getItemSize(idx);
		return {
			name,
			fullPath: joinWinPath(this.explorer.getRoot(), name),
			kind,
			isDirectory: kind === EXPLORER_ITEM_KIND.Folder || kind === EXPLORER_ITEM_KIND.Drive,
			size,
		};
	}
}
