// POSIX-like mount adapter exposing a WebUSB MTP device's storages for GVfsManager.
import {
	MTP_ALL_FORMATS,
	MTP_FORMAT_ASSOCIATION,
	MTP_FORMAT_UNDEFINED,
	MTP_ROOT_PARENT,
	type MtpClient,
	type MtpObjectInfo,
	type MtpStorageInfo,
} from './mtpClient';

export interface MtpStat {
	isFile: boolean;
	isDirectory: boolean;
	size: number;
	mtimeMs: number;
	handle?: number;
	storageId?: number;
}

export interface MtpStatfs {
	totalBytes: number;
	freeBytes: number;
	usedBytes: number;
}

interface ResolvedNode {
	kind: 'root' | 'storage' | 'object';
	storageId?: number;
	handle?: number;
	info?: MtpObjectInfo;
	storageInfo?: MtpStorageInfo;
}

const normalizePosix = (path: string): string => {
	const parts: string[] = [];
	for (const seg of path.split('/')) {
		if (!seg || seg === '.') continue;
		if (seg === '..') parts.pop();
		else parts.push(seg);
	}
	return '/' + parts.join('/');
};

const parseMtpDate = (value: string): number => {
	// MTP timestamps use YYYYMMDDTHHMMSS[.s][Z|+-HHMM]
	const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})/.exec(value);
	if (!m) return 0;
	return Date.UTC(
		Number(m[1]),
		Number(m[2]) - 1,
		Number(m[3]),
		Number(m[4]),
		Number(m[5]),
		Number(m[6])
	);
};

export class MtpMount {
	readonly client: MtpClient;
	readonly id: string;
	readonly label: string;

	private storages = new Map<string, MtpStorageInfo>();
	private dirCache = new Map<string, Map<string, MtpObjectInfo>>();
	private mounted = false;

	constructor(client: MtpClient, label = 'MTP Device') {
		this.client = client;
		this.label = label;
		this.id = `mtp:${client.device.vendorId.toString(16)}:${client.device.productId.toString(16)}`;
	}

	async mount(): Promise<void> {
		if (this.mounted) return;
		await this.client.openSession(1);
		await this.refreshStorages();
		this.mounted = true;
	}

	async refreshStorages(): Promise<MtpStorageInfo[]> {
		this.storages.clear();
		this.dirCache.clear();
		const ids = await this.client.getStorageIDs();
		const list: MtpStorageInfo[] = [];
		for (let i = 0; i < ids.length; i++) {
			const info = await this.client.getStorageInfo(ids[i]);
			const rawName = (info.storageDescription || info.volumeIdentifier || `Storage ${i + 1}`).trim();
			const safeName = rawName.replace(/[\/\\]/g, '_') || `Storage_${i + 1}`;
			const name = this.storages.has(safeName) ? `${safeName}_${i + 1}` : safeName;
			this.storages.set(name, info);
			list.push(info);
		}
		return list;
	}

	private async loadDirectory(dirPath: string, storageId: number, parentHandle: number): Promise<Map<string, MtpObjectInfo>> {
		const cached = this.dirCache.get(dirPath);
		if (cached) return cached;
		const handles = await this.client.getObjectHandles(storageId, MTP_ALL_FORMATS, parentHandle);
		const map = new Map<string, MtpObjectInfo>();
		for (const handle of handles) {
			const info = await this.client.getObjectInfo(handle);
			if (info.filename) map.set(info.filename, info);
		}
		this.dirCache.set(dirPath, map);
		return map;
	}

	private async resolve(path: string): Promise<ResolvedNode> {
		const norm = normalizePosix(path);
		if (norm === '/') return { kind: 'root' };
		const parts = norm.split('/').filter(Boolean);
		const storageName = parts[0];
		const storage = this.storages.get(storageName);
		if (!storage) throw Object.assign(new Error(`ENOENT: ${norm}`), { code: 'ENOENT' });
		if (parts.length === 1) {
			return { kind: 'storage', storageId: storage.storageId, handle: MTP_ROOT_PARENT, storageInfo: storage };
		}
		let currentPath = '/' + storageName;
		let parentHandle = MTP_ROOT_PARENT;
		let currentInfo: MtpObjectInfo | undefined;
		for (let i = 1; i < parts.length; i++) {
			const entries = await this.loadDirectory(currentPath, storage.storageId, parentHandle);
			const next = entries.get(parts[i]);
			if (!next) throw Object.assign(new Error(`ENOENT: ${norm}`), { code: 'ENOENT' });
			currentInfo = next;
			parentHandle = next.handle;
			currentPath += '/' + parts[i];
		}
		return {
			kind: 'object',
			storageId: storage.storageId,
			handle: currentInfo!.handle,
			info: currentInfo,
		};
	}

	async stat(path: string): Promise<MtpStat> {
		const node = await this.resolve(path);
		if (node.kind === 'root') {
			return { isFile: false, isDirectory: true, size: 0, mtimeMs: 0 };
		}
		if (node.kind === 'storage') {
			return {
				isFile: false,
				isDirectory: true,
				size: 0,
				mtimeMs: 0,
				storageId: node.storageId,
				handle: MTP_ROOT_PARENT,
			};
		}
		const info = node.info!;
		const isDir = info.objectFormat === MTP_FORMAT_ASSOCIATION;
		return {
			isFile: !isDir,
			isDirectory: isDir,
			size: info.objectCompressedSize,
			mtimeMs: parseMtpDate(info.modificationDate),
			handle: info.handle,
			storageId: info.storageId,
		};
	}

	async readdir(path: string): Promise<string[]> {
		const norm = normalizePosix(path);
		const node = await this.resolve(norm);
		if (node.kind === 'root') {
			return [...this.storages.keys()].sort();
		}
		if (node.kind === 'storage') {
			const map = await this.loadDirectory(norm, node.storageId!, MTP_ROOT_PARENT);
			return [...map.keys()].sort();
		}
		if (node.info!.objectFormat !== MTP_FORMAT_ASSOCIATION) {
			throw Object.assign(new Error(`ENOTDIR: ${norm}`), { code: 'ENOTDIR' });
		}
		const map = await this.loadDirectory(norm, node.storageId!, node.handle!);
		return [...map.keys()].sort();
	}

	async readFile(path: string): Promise<Uint8Array> {
		const norm = normalizePosix(path);
		const node = await this.resolve(norm);
		if (node.kind !== 'object' || node.info!.objectFormat === MTP_FORMAT_ASSOCIATION) {
			throw Object.assign(new Error(`EISDIR: ${norm}`), { code: 'EISDIR' });
		}
		return this.client.getObject(node.handle!);
	}

	async writeFile(path: string, data: Uint8Array): Promise<void> {
		const norm = normalizePosix(path);
		const parts = norm.split('/').filter(Boolean);
		if (parts.length < 2) {
			throw Object.assign(new Error(`EROFS: cannot write to ${norm}`), { code: 'EROFS' });
		}
		const filename = parts[parts.length - 1];
		const parentPath = '/' + parts.slice(0, -1).join('/');
		const parent = await this.resolve(parentPath);
		if (parent.kind === 'root' || (parent.kind === 'object' && parent.info!.objectFormat !== MTP_FORMAT_ASSOCIATION)) {
			throw Object.assign(new Error(`ENOTDIR: ${parentPath}`), { code: 'ENOTDIR' });
		}
		// Delete existing object with same name before replacing, since MTP has no overwrite op.
		const existingDir = await this.loadDirectory(parentPath, parent.storageId!, parent.handle!);
		const existing = existingDir.get(filename);
		if (existing) {
			await this.client.deleteObject(existing.handle);
		}
		await this.client.sendObjectInfo(parent.storageId!, parent.handle!, {
			filename,
			size: data.length,
			objectFormat: MTP_FORMAT_UNDEFINED,
		});
		await this.client.sendObject(data);
		this.dirCache.delete(parentPath);
	}

	async unlink(path: string): Promise<void> {
		const norm = normalizePosix(path);
		const node = await this.resolve(norm);
		if (node.kind !== 'object') {
			throw Object.assign(new Error(`EPERM: cannot unlink ${norm}`), { code: 'EPERM' });
		}
		await this.client.deleteObject(node.handle!);
		const parentPath = norm.slice(0, norm.lastIndexOf('/')) || '/';
		this.dirCache.delete(parentPath);
		this.dirCache.delete(norm);
	}

	async statfs(): Promise<MtpStatfs> {
		let totalBytes = 0;
		let freeBytes = 0;
		for (const info of this.storages.values()) {
			totalBytes += info.maxCapacity;
			freeBytes += info.freeSpaceInBytes;
		}
		return {
			totalBytes,
			freeBytes,
			usedBytes: Math.max(0, totalBytes - freeBytes),
		};
	}

	async unmount(): Promise<void> {
		this.dirCache.clear();
		this.storages.clear();
		this.mounted = false;
		await this.client.disconnect();
	}
}
