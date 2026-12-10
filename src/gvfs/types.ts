// Core GVfs interfaces: virtual filesystem backends, mounts, metadata maps,
// and reactive change events.

export interface GVfsStat {
	isFile: boolean;
	isDirectory: boolean;
	isSymlink: boolean;
	size: number;
	mtimeMs: number;
	atimeMs: number;
	ctimeMs: number;
	birthtimeMs?: number;
	mode: number;
	uid: number;
	gid: number;
	dev?: number;
	ino: number;
	nlink: number;
	rdev: number;
	blksize: number;
	blocks: number;
	// Optional GVfs-specific extended attributes (e.g. trash:///).
	trashItemCount?: number;
	originalPath?: string;
	deletionDate?: string;
}

export interface GVfsStatFs {
	type: string;
	totalBytes: number | null;
	freeBytes: number | null;
	availableBytes: number | null;
	usedBytes?: number;
	filesystemId: string;
	maxNameLength?: number;
	capacityScope?: 'origin' | 'mount' | 'shared-kernel';
}

export interface GVfsChangeEvent {
	type: 'create' | 'modify' | 'delete' | 'rename' | 'mount' | 'unmount';
	path: string;
	uri?: string;
	mountKey?: string;
}

export interface GVfsBackend {
	readonly scheme: string;
	readonly id: string;
	readonly label: string;
	readonly iconName: string;
	readonly iconUrl?: string;
	readonly dimmedIconUrl?: string;
	readonly pixelatedIcon?: boolean;
	readonly mounted: boolean;
	readonly removable: boolean;
	readonly canEject: boolean;
	readonly keepWhenUnmounted?: boolean;
	readonly readOnly: boolean;
	readonly friendlyMountPath?: string;
	readonly metadata?: Readonly<Record<string, string | number | boolean>>;
	stat(relPath: string): Promise<GVfsStat>;
	readdir(relPath: string): Promise<string[]>;
	readFile(relPath: string): Promise<Uint8Array>;
	writeFile?(relPath: string, data: Uint8Array): Promise<void>;
	mkdir?(relPath: string, recursive?: boolean): Promise<void>;
	unlink?(relPath: string): Promise<void>;
	rm?(relPath: string, recursive?: boolean): Promise<void>;
	rename?(fromRelPath: string, toRelPath: string, noReplace?: boolean): Promise<void>;
	statfs?(): Promise<GVfsStatFs>;
	mount?(): Promise<void> | void;
	unmount?(): Promise<void> | void;
	subscribe?(listener: (event: GVfsChangeEvent) => void): () => void;
}

export interface GVfsMount {
	readonly key: string;
	readonly scheme: string;
	readonly id: string;
	readonly uri: string;
	readonly label: string;
	readonly iconName: string;
	readonly iconUrl?: string;
	readonly dimmedIconUrl?: string;
	readonly pixelatedIcon?: boolean;
	readonly mountPath: string;
	readonly friendlyPath?: string;
	readonly mounted: boolean;
	readonly removable: boolean;
	readonly canEject: boolean;
	readonly readOnly: boolean;
	readonly metadata?: Readonly<Record<string, string | number | boolean>>;
	readonly backend: GVfsBackend;
}

export interface GVfsMountInfo {
	readonly key: string;
	readonly scheme: string;
	readonly id: string;
	readonly uri: string;
	readonly label: string;
	readonly iconName: string;
	readonly iconUrl?: string;
	readonly dimmedIconUrl?: string;
	readonly pixelatedIcon?: boolean;
	readonly mountPath: string;
	readonly friendlyPath?: string;
	readonly mounted: boolean;
	readonly removable: boolean;
	readonly canEject: boolean;
	readonly readOnly: boolean;
	readonly metadata?: Readonly<Record<string, string | number | boolean>>;
}

export type GVfsMetadataValue = string | string[];
export type GVfsMetadataMap = Record<string, GVfsMetadataValue>;

export type StandardGVfsMetadataKey =
	| 'metadata::highlight-color-background'
	| 'metadata::highlight-color-foreground'
	| 'metadata::emblems'
	| 'metadata::custom-icon'
	| 'metadata::annotation'
	| 'metadata::trusted';

export interface GVfsMetadataChangeEvent {
	uri: string;
	key?: string;
	value?: GVfsMetadataValue;
	action: 'set' | 'unset' | 'move' | 'delete' | 'reload';
	toUri?: string;
}
