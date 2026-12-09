// TypeScript port of gvfsd-trash (FreeDesktop Trash Specification 1.0):
// backs trash:/// with /home/user/.local/share/Trash/{files,info}.
import type { GVfsBackend, GVfsChangeEvent, GVfsStat, GVfsStatFs } from './types';

const S_IFDIR = 0o040000;
const GUEST_UID = 1000;
const GUEST_GID = 1000;

export interface TrashFsAdapter {
	stat(path: string): Promise<GVfsStat>;
	readdir(path: string): Promise<string[]>;
	readFileBytes(path: string): Promise<Uint8Array>;
	writeFileBytes(path: string, data: Uint8Array): Promise<void>;
	mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
	rm(path: string, options?: { recursive?: boolean }): Promise<void>;
	rename(from: string, to: string): Promise<void>;
	exists?(path: string): Promise<boolean>;
	statfs?(path: string): Promise<GVfsStatFs>;
}

export interface TrashInfoRecord {
	path: string;
	deletionDate: string;
}

export interface TrashItem {
	name: string;
	uri: string;
	originalPath: string;
	deletionDate: string;
	size: number;
	isDirectory: boolean;
	mtimeMs: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const makeFsError = (code: string, syscall: string, path: string): Error & { code: string; path: string } => {
	const error = new Error(code + ': ' + syscall + " '" + path + "'") as Error & { code: string; path: string };
	error.code = code;
	error.path = path;
	return error;
};

const hashPath = (path: string): number => {
	let hash = 0x811c9dc5;
	for (let index = 0; index < path.length; index++) {
		hash = Math.imul(hash ^ path.charCodeAt(index), 0x01000193) >>> 0;
	}
	return hash || 1;
};

const normalizeRel = (relPath: string): string => {
	const cleaned = relPath.replace(/\/+/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
	return cleaned;
};

const normalizeAbs = (absPath: string): string => {
	const cleaned = absPath.replace(/\/+/g, '/');
	return cleaned.length > 1 ? cleaned.replace(/\/+$/, '') : cleaned;
};

const parentOf = (absPath: string): string => {
	const index = absPath.lastIndexOf('/');
	return index <= 0 ? '/' : absPath.slice(0, index);
};

const baseOf = (absPath: string): string => {
	const index = absPath.lastIndexOf('/');
	return index < 0 ? absPath : absPath.slice(index + 1);
};

// RFC 2396 path encoding: keep '/' separators, encode each path segment.
export const encodeTrashPath = (absPath: string): string =>
	normalizeAbs(absPath)
		.split('/')
		.map((segment) => encodeURIComponent(segment))
		.join('/');

export const decodeTrashPath = (rawPath: string): string =>
	rawPath
		.split('/')
		.map((segment) => {
			try {
				return decodeURIComponent(segment);
			} catch {
				return segment;
			}
		})
		.join('/');

export const formatTrashDeletionDate = (date: Date = new Date()): string => {
	const pad = (value: number): string => String(value).padStart(2, '0');
	return (
		date.getFullYear() +
		'-' +
		pad(date.getMonth() + 1) +
		'-' +
		pad(date.getDate()) +
		'T' +
		pad(date.getHours()) +
		':' +
		pad(date.getMinutes()) +
		':' +
		pad(date.getSeconds())
	);
};

export const formatTrashInfo = (originalPath: string, deletionDate: string): string =>
	'[Trash Info]\nPath=' + encodeTrashPath(originalPath) + '\nDeletionDate=' + deletionDate + '\n';

export const parseTrashInfo = (text: string): TrashInfoRecord | null => {
	let inSection = false;
	let pathValue: string | null = null;
	let dateValue: string | null = null;
	for (const rawLine of text.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith('#')) continue;
		if (line.startsWith('[') && line.endsWith(']')) {
			inSection = line === '[Trash Info]';
			continue;
		}
		if (!inSection) continue;
		const eq = line.indexOf('=');
		if (eq <= 0) continue;
		const key = line.slice(0, eq).trim();
		const value = line.slice(eq + 1).trim();
		if (key === 'Path') pathValue = decodeTrashPath(value);
		else if (key === 'DeletionDate') dateValue = value;
	}
	if (pathValue === null) return null;
	return { path: pathValue, deletionDate: dateValue ?? '' };
};

export class GVfsTrashBackend implements GVfsBackend {
	readonly scheme = 'trash';
	readonly id = 'local';
	readonly label = 'Trash';
	readonly iconName = 'user-trash';
	readonly mounted = true;
	readonly removable = false;
	readonly canEject = false;
	readonly readOnly = false;

	private readonly fs: TrashFsAdapter;
	private readonly homeDir: string;
	private readonly trashRoot: string;
	private readonly filesDir: string;
	private readonly infoDir: string;
	private readonly listeners = new Set<(event: GVfsChangeEvent) => void>();

	constructor(fs: TrashFsAdapter, homeDir = '/home/user') {
		this.fs = fs;
		this.homeDir = normalizeAbs(homeDir);
		this.trashRoot = this.homeDir + '/.local/share/Trash';
		this.filesDir = this.trashRoot + '/files';
		this.infoDir = this.trashRoot + '/info';
	}

	private emit(type: GVfsChangeEvent['type'], path: string): void {
		const event: GVfsChangeEvent = {
			type,
			path,
			uri: path === '/' ? 'trash:///' : 'trash:///' + path.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/'),
			mountKey: this.scheme + ':' + this.id,
		};
		for (const listener of this.listeners) {
			try {
				listener(event);
			} catch {
				// isolate subscriber errors
			}
		}
	}

	subscribe(listener: (event: GVfsChangeEvent) => void): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	private async pathExists(path: string): Promise<boolean> {
		if (this.fs.exists) return this.fs.exists(path);
		try {
			await this.fs.stat(path);
			return true;
		} catch {
			return false;
		}
	}

	private async ensureTrashDirs(): Promise<void> {
		await this.fs.mkdir(this.filesDir, { recursive: true });
		await this.fs.mkdir(this.infoDir, { recursive: true });
	}

	private async readTrashInfo(name: string): Promise<TrashInfoRecord | null> {
		try {
			const bytes = await this.fs.readFileBytes(this.infoDir + '/' + name + '.trashinfo');
			return parseTrashInfo(decoder.decode(bytes));
		} catch {
			return null;
		}
	}

	private async allocateTrashName(baseName: string): Promise<string> {
		const safeBase = baseName || 'item';
		let candidate = safeBase;
		let suffix = 2;
		while (
			(await this.pathExists(this.filesDir + '/' + candidate)) ||
			(await this.pathExists(this.infoDir + '/' + candidate + '.trashinfo'))
		) {
			candidate = safeBase + '.' + suffix;
			suffix++;
		}
		return candidate;
	}

	async listTrash(): Promise<TrashItem[]> {
		let names: string[];
		try {
			names = await this.fs.readdir(this.filesDir);
		} catch {
			return [];
		}
		const items: TrashItem[] = [];
		for (const name of names) {
			if (!name || name === '.' || name === '..') continue;
			const filePath = this.filesDir + '/' + name;
			let info: TrashInfoRecord | null = null;
			let stat: GVfsStat;
			try {
				stat = await this.fs.stat(filePath);
				info = await this.readTrashInfo(name);
			} catch {
				continue;
			}
			items.push({
				name,
				uri: 'trash:///' + encodeURIComponent(name),
				originalPath: info?.path ?? this.homeDir + '/' + name,
				deletionDate: info?.deletionDate ?? '',
				size: stat.size,
				isDirectory: stat.isDirectory,
				mtimeMs: stat.mtimeMs,
			});
		}
		return items.sort((a, b) => a.name.localeCompare(b.name));
	}

	async moveToTrash(absPath: string): Promise<TrashItem> {
		const source = normalizeAbs(absPath);
		if (!source || source === '/' || source === this.trashRoot || source.startsWith(this.trashRoot + '/')) {
			throw makeFsError('EINVAL', 'trash', source);
		}
		const stat = await this.fs.stat(source);
		await this.ensureTrashDirs();
		const trashName = await this.allocateTrashName(baseOf(source));
		const deletionDate = formatTrashDeletionDate();
		const infoPath = this.infoDir + '/' + trashName + '.trashinfo';
		const destPath = this.filesDir + '/' + trashName;

		await this.fs.writeFileBytes(infoPath, encoder.encode(formatTrashInfo(source, deletionDate)));
		try {
			await this.fs.rename(source, destPath);
		} catch (error) {
			await this.fs.rm(infoPath, { recursive: false }).catch(() => {});
			throw error;
		}
		this.emit('create', '/' + trashName);
		return {
			name: trashName,
			uri: 'trash:///' + encodeURIComponent(trashName),
			originalPath: source,
			deletionDate,
			size: stat.size,
			isDirectory: stat.isDirectory,
			mtimeMs: stat.mtimeMs,
		};
	}

	async restoreFromTrash(name: string): Promise<string> {
		const cleanName = normalizeRel(name);
		if (!cleanName || cleanName.includes('/')) {
			throw makeFsError('EINVAL', 'restore', name);
		}
		const trashedFile = this.filesDir + '/' + cleanName;
		const infoPath = this.infoDir + '/' + cleanName + '.trashinfo';
		if (!(await this.pathExists(trashedFile))) {
			throw makeFsError('ENOENT', 'restore', trashedFile);
		}
		const info = await this.readTrashInfo(cleanName);
		if (!info || !info.path) {
			throw makeFsError('ENOENT', 'restore', infoPath);
		}
		const destination = normalizeAbs(info.path);
		if (await this.pathExists(destination)) {
			throw makeFsError('EEXIST', 'restore', destination);
		}
		const parent = parentOf(destination);
		if (parent !== '/') {
			await this.fs.mkdir(parent, { recursive: true });
		}
		await this.fs.rename(trashedFile, destination);
		await this.fs.rm(infoPath, { recursive: false }).catch(() => {});
		this.emit('delete', '/' + cleanName);
		return destination;
	}

	async emptyTrash(): Promise<number> {
		let count = 0;
		let fileNames: string[] = [];
		try {
			fileNames = await this.fs.readdir(this.filesDir);
		} catch {
			fileNames = [];
		}
		for (const name of fileNames) {
			if (!name || name === '.' || name === '..') continue;
			await this.fs.rm(this.filesDir + '/' + name, { recursive: true }).catch(() => {});
			count++;
		}
		let infoNames: string[] = [];
		try {
			infoNames = await this.fs.readdir(this.infoDir);
		} catch {
			infoNames = [];
		}
		for (const name of infoNames) {
			if (!name || name === '.' || name === '..') continue;
			await this.fs.rm(this.infoDir + '/' + name, { recursive: true }).catch(() => {});
		}
		this.emit('delete', '/');
		return count;
	}

	async stat(relPath: string): Promise<GVfsStat> {
		const clean = normalizeRel(relPath);
		if (!clean) {
			let itemCount = 0;
			let mtimeMs = Date.now();
			try {
				const dirStat = await this.fs.stat(this.filesDir);
				mtimeMs = dirStat.mtimeMs;
				const entries = await this.fs.readdir(this.filesDir);
				itemCount = entries.filter((name) => name && name !== '.' && name !== '..').length;
			} catch {
				itemCount = 0;
			}
			return {
				isFile: false,
				isDirectory: true,
				isSymlink: false,
				size: 0,
				mtimeMs,
				atimeMs: mtimeMs,
				ctimeMs: mtimeMs,
				birthtimeMs: mtimeMs,
				mode: S_IFDIR | 0o700,
				uid: GUEST_UID,
				gid: GUEST_GID,
				dev: 0,
				ino: hashPath('trash:///'),
				nlink: 2,
				rdev: 0,
				blksize: 4096,
				blocks: 0,
				trashItemCount: itemCount,
			};
		}
		const target = this.filesDir + '/' + clean;
		const stat = await this.fs.stat(target);
		const topLevel = clean.split('/')[0];
		const info = !clean.includes('/') ? await this.readTrashInfo(topLevel) : null;
		return info
			? { ...stat, originalPath: info.path, deletionDate: info.deletionDate }
			: stat;
	}

	async readdir(relPath: string): Promise<string[]> {
		const clean = normalizeRel(relPath);
		const target = clean ? this.filesDir + '/' + clean : this.filesDir;
		try {
			const entries = await this.fs.readdir(target);
			return entries.filter((name) => name && name !== '.' && name !== '..');
		} catch (error) {
			if (!clean && (error as { code?: string })?.code === 'ENOENT') return [];
			throw error;
		}
	}

	async readFile(relPath: string): Promise<Uint8Array> {
		const clean = normalizeRel(relPath);
		if (!clean) throw makeFsError('EISDIR', 'open', 'trash:///');
		return this.fs.readFileBytes(this.filesDir + '/' + clean);
	}

	async unlink(relPath: string): Promise<void> {
		await this.rm(relPath, false);
	}

	async rm(relPath: string, recursive = false): Promise<void> {
		const clean = normalizeRel(relPath);
		if (!clean) {
			await this.emptyTrash();
			return;
		}
		await this.fs.rm(this.filesDir + '/' + clean, { recursive });
		if (!clean.includes('/')) {
			await this.fs.rm(this.infoDir + '/' + clean + '.trashinfo', { recursive: false }).catch(() => {});
		}
		this.emit('delete', '/' + clean);
	}

	async statfs(): Promise<GVfsStatFs> {
		if (this.fs.statfs) {
			try {
				const base = await this.fs.statfs(this.homeDir);
				return {
					...base,
					type: 'trash',
					filesystemId: 'gvfs:trash',
				};
			} catch {
				// Fall back to synthetic metadata when home statfs is unavailable.
			}
		}
		return {
			type: 'trash',
			filesystemId: 'gvfs:trash',
			totalBytes: null,
			freeBytes: null,
			availableBytes: null,
			maxNameLength: 255,
			capacityScope: 'mount',
		};
	}
}
