// GVfsManager singleton: tracks mounted GVfsBackend instances, maps them to
// deterministic POSIX paths under /run/user/1000/gvfs/<scheme>:<id> (and
// optional /mnt/<slug> aliases), and emits reactive mount/change notifications.
import type { GVfsBackend, GVfsChangeEvent, GVfsMount, GVfsMountInfo } from './types';
import type { DiskDriveInfo, DiskMountManager, DiskVolumeStatFs } from '../storage/fs/diskMountManager';

export const GVFS_MOUNT_ROOT = '/run/user/1000/gvfs';

// /mnt/vm (vmDiskMount.ts) exists with no VM disks mounted, so a file manager opening
// it sees an empty directory instead of ENOENT
export const VM_MOUNT_DIR = '/mnt/vm';

const VIRTUAL_ANCESTORS = new Set(['/run', '/run/user', '/run/user/1000', GVFS_MOUNT_ROOT, VM_MOUNT_DIR]);

const sanitizeSegment = (value: string): string =>
	value.trim().replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'default';

const normalizePosix = (absPath: string): string => {
	const collapsed = absPath.replace(/\/+/g, '/');
	return collapsed.length > 1 ? collapsed.replace(/\/+$/, '') : collapsed;
};

const under = (path: string, prefix: string): boolean => path === prefix || path.startsWith(prefix + '/');

const mountUriFor = (scheme: string, id: string): string => {
	if (scheme === 'trash') return 'trash:///';
	return scheme + '://' + encodeURIComponent(id) + '/';
};

const toMountInfo = (mount: GVfsMount): GVfsMountInfo => ({
	key: mount.key,
	scheme: mount.scheme,
	id: mount.id,
	uri: mount.uri,
	label: mount.label,
	iconName: mount.iconName,
	iconUrl: mount.iconUrl,
	dimmedIconUrl: mount.dimmedIconUrl,
	pixelatedIcon: mount.pixelatedIcon,
	mountPath: mount.mountPath,
	friendlyPath: mount.friendlyPath,
	mounted: mount.mounted,
	removable: mount.removable,
	canEject: mount.canEject,
	readOnly: mount.readOnly,
	metadata: mount.metadata,
});

export interface GVfsMountOptions {
	friendlyPath?: string;
}

export interface GVfsResolvedTarget {
	mount: GVfsMount;
	relPath: string;
}

export class GVfsManager {
	private readonly mounts = new Map<string, GVfsMount>();
	private readonly backendUnsubs = new Map<string, () => void>();
	private readonly mountListeners = new Set<(mounts: GVfsMount[]) => void>();
	private readonly changeListeners = new Set<(event: GVfsChangeEvent) => void>();
	private readonly volumeListeners = new Set<(volumes: DiskVolumeStatFs[]) => void>();
	private diskManager: DiskMountManager | null = null;
	private diskUnsub: (() => void) | null = null;
	// directory -> mounter run the first time anything looks under it
	private readonly lazyRoots = new Map<string, () => void>();

	// mounts that are cheap to declare but not worth creating at boot (every VM disk
	// under /mnt/vm) are created the first time a path under ROOT is listed or resolved
	registerLazyMountRoot(root: string, mounter: () => void): void {
		this.lazyRoots.set(normalizePosix(root), mounter);
	}

	private touchLazy(path: string): void {
		if (this.lazyRoots.size === 0) return;
		for (const [root, mounter] of this.lazyRoots) {
			if (!under(path, root)) continue;
			this.lazyRoots.delete(root);
			try {
				mounter();
			} catch {
				// a failed mounter leaves the directory empty
			}
		}
	}

	attachDiskManager(manager: DiskMountManager): void {
		if (this.diskManager === manager) return;
		this.diskUnsub?.();
		this.diskManager = manager;
		this.diskUnsub = manager.subscribe(() => {
			this.emitVolumes();
		});
		this.emitVolumes();
	}

	getDiskManager(): DiskMountManager | null {
		return this.diskManager;
	}

	getDrives(): DiskDriveInfo[] {
		return this.diskManager ? this.diskManager.getDrives() : [];
	}

	getVolumes(): DiskVolumeStatFs[] {
		return this.diskManager ? this.diskManager.getMountedVolumeStatFs() : [];
	}

	getStatFsForPath(absPath: string): DiskVolumeStatFs | null {
		return this.diskManager ? this.diskManager.getStatFsForPath(absPath) : null;
	}

	subscribeVolumes(listener: (volumes: DiskVolumeStatFs[]) => void): () => void {
		this.volumeListeners.add(listener);
		return () => {
			this.volumeListeners.delete(listener);
		};
	}

	private emitVolumes(): void {
		const snapshot = this.getVolumes();
		for (const listener of this.volumeListeners) {
			try {
				listener(snapshot);
			} catch {
				// isolate subscriber errors
			}
		}
	}

	mount(backend: GVfsBackend, options: GVfsMountOptions = {}): GVfsMount {
		const scheme = sanitizeSegment(backend.scheme.toLowerCase());
		const id = sanitizeSegment(backend.id);
		const key = scheme + ':' + id;
		const mountPath = GVFS_MOUNT_ROOT + '/' + key;

		let friendlyPath: string | undefined;
		const rawFriendly = options.friendlyPath ?? backend.friendlyMountPath;
		if (rawFriendly) {
			const normalized = normalizePosix(rawFriendly);
			if (normalized.startsWith('/mnt/') && normalized.length > '/mnt/'.length) {
				friendlyPath = normalized;
			}
		}

		// Replace existing mount cleanly if the same key is re-mounted.
		if (this.mounts.has(key)) {
			this.backendUnsubs.get(key)?.();
			this.backendUnsubs.delete(key);
		}

		const mount: GVfsMount = {
			key,
			scheme,
			id,
			uri: mountUriFor(scheme, id),
			get label() {
				return backend.label;
			},
			iconName: backend.iconName,
			iconUrl: backend.iconUrl,
			dimmedIconUrl: backend.dimmedIconUrl,
			pixelatedIcon: backend.pixelatedIcon,
			mountPath,
			friendlyPath,
			get mounted() {
				return backend.mounted;
			},
			removable: backend.removable,
			canEject: backend.canEject,
			readOnly: backend.readOnly,
			get metadata() {
				return backend.metadata;
			},
			backend,
		};

		this.mounts.set(key, mount);
		if (typeof backend.subscribe === 'function') {
			const unsub = backend.subscribe((event) => {
				const rel = event.path.startsWith('/') ? event.path : '/' + event.path;
				const posixPath = rel === '/' ? mount.mountPath : mount.mountPath + rel;
				this.emitChange({
					...event,
					path: posixPath,
					mountKey: key,
				});
				if (mount.friendlyPath) {
					const friendlyEventPath = rel === '/' ? mount.friendlyPath : mount.friendlyPath + rel;
					this.emitChange({
						...event,
						path: friendlyEventPath,
						mountKey: key,
					});
				}
			});
			this.backendUnsubs.set(key, unsub);
		}

		this.emitMounts();
		this.emitChange({ type: 'mount', path: mountPath, uri: mount.uri, mountKey: key });
		if (friendlyPath) {
			this.emitChange({ type: 'mount', path: friendlyPath, uri: mount.uri, mountKey: key });
		}
		return mount;
	}

	async unmount(keyOrPathOrUri: string, options: { remove?: boolean } = {}): Promise<boolean> {
		const target = this.findMount(keyOrPathOrUri);
		if (!target) return false;

		const keepListed = Boolean(target.backend.keepWhenUnmounted) && !options.remove;
		if (!keepListed) {
			this.backendUnsubs.get(target.key)?.();
			this.backendUnsubs.delete(target.key);
			this.mounts.delete(target.key);
		}

		if (typeof target.backend.unmount === 'function') {
			await target.backend.unmount();
		}

		this.emitMounts();
		this.emitChange({ type: 'unmount', path: target.mountPath, uri: target.uri, mountKey: target.key });
		if (target.friendlyPath) {
			this.emitChange({ type: 'unmount', path: target.friendlyPath, uri: target.uri, mountKey: target.key });
		}
		return true;
	}

	async remount(keyOrPathOrUri: string): Promise<boolean> {
		const target = this.findMount(keyOrPathOrUri);
		if (!target) return false;
		if (!target.backend.mounted) {
			if (typeof target.backend.mount === 'function') {
				await target.backend.mount();
			}
			if (!target.backend.mounted) return false;
			this.emitMounts();
			this.emitChange({ type: 'mount', path: target.mountPath, uri: target.uri, mountKey: target.key });
			if (target.friendlyPath) {
				this.emitChange({ type: 'mount', path: target.friendlyPath, uri: target.uri, mountKey: target.key });
			}
		}
		return true;
	}

	private findMount(keyOrPathOrUri: string): GVfsMount | undefined {
		const direct = this.mounts.get(keyOrPathOrUri);
		if (direct) return direct;
		const normalized = keyOrPathOrUri.startsWith('/') ? normalizePosix(keyOrPathOrUri) : keyOrPathOrUri;
		for (const mount of this.mounts.values()) {
			if (mount.mountPath === normalized || mount.friendlyPath === normalized || mount.uri === normalized) {
				return mount;
			}
		}
		return undefined;
	}

	getMount(key: string): GVfsMount | undefined {
		return this.mounts.get(key);
	}

	getMountByScheme(scheme: string): GVfsMount | undefined {
		const wanted = scheme.toLowerCase();
		for (const mount of this.mounts.values()) {
			if (mount.scheme === wanted) return mount;
		}
		return undefined;
	}

	listMounts(): GVfsMount[] {
		return [...this.mounts.values()].sort((a, b) => a.key.localeCompare(b.key));
	}

	listMountInfos(): GVfsMountInfo[] {
		return this.listMounts().map(toMountInfo);
	}

	resolvePosixPath(absPath: string): GVfsResolvedTarget | null {
		const target = normalizePosix(absPath);
		this.touchLazy(target);
		for (const mount of this.mounts.values()) {
			if (!mount.backend.mounted) continue;
			if (under(target, mount.mountPath)) {
				const rel = target.slice(mount.mountPath.length) || '/';
				return { mount, relPath: rel };
			}
			if (mount.friendlyPath && under(target, mount.friendlyPath)) {
				const rel = target.slice(mount.friendlyPath.length) || '/';
				return { mount, relPath: rel };
			}
		}
		return null;
	}

	resolveUri(uri: string): GVfsResolvedTarget | null {
		const trimmed = uri.trim();
		const schemeEnd = trimmed.indexOf('://');
		if (schemeEnd <= 0) return null;
		const scheme = trimmed.slice(0, schemeEnd).toLowerCase();
		const rest = trimmed.slice(schemeEnd + 3);
		if (scheme === 'trash') {
			const mount = this.getMountByScheme('trash');
			if (!mount || !mount.backend.mounted) return null;
			const rawRel = rest.replace(/^\/+/, '');
			const decoded = rawRel
				? '/' +
					rawRel
						.split('/')
						.map((segment) => {
							try {
								return decodeURIComponent(segment);
							} catch {
								return segment;
							}
						})
						.join('/')
				: '/';
			return { mount, relPath: decoded };
		}
		const slash = rest.indexOf('/');
		const rawId = slash < 0 ? rest : rest.slice(0, slash);
		let id = rawId;
		try {
			id = decodeURIComponent(rawId);
		} catch {
			// keep raw id
		}
		const mount = this.mounts.get(scheme + ':' + sanitizeSegment(id));
		if (!mount || !mount.backend.mounted) return null;
		const rawRel = slash < 0 ? '' : rest.slice(slash + 1);
		const decoded = rawRel
			? '/' +
				rawRel
					.split('/')
					.map((segment) => {
						try {
							return decodeURIComponent(segment);
						} catch {
							return segment;
						}
					})
					.join('/')
			: '/';
		return { mount, relPath: decoded };
	}

	isVirtualAncestorDir(absPath: string): boolean {
		const norm = normalizePosix(absPath);
		this.touchLazy(norm);
		if (VIRTUAL_ANCESTORS.has(norm)) return true;
		if (norm.startsWith('/mnt/') && norm.length > '/mnt/'.length) {
			const prefix = norm + '/';
			for (const mount of this.mounts.values()) {
				if (mount.backend.mounted && mount.friendlyPath && mount.friendlyPath.startsWith(prefix)) {
					return true;
				}
			}
		}
		return false;
	}

	getVirtualSubdirs(dirPath: string): string[] {
		const target = normalizePosix(dirPath);
		this.touchLazy(target);
		if (target === '/run') return ['user'];
		if (target === '/run/user') return ['1000'];
		if (target === '/run/user/1000') return ['gvfs'];
		if (target === GVFS_MOUNT_ROOT) {
			return this.listMounts()
				.filter((mount) => mount.backend.mounted)
				.map((mount) => mount.key);
		}
		if (target.startsWith('/mnt/') && target.length > '/mnt/'.length) {
			const prefix = target + '/';
			const names = new Set<string>();
			for (const mount of this.mounts.values()) {
				if (!mount.backend.mounted || !mount.friendlyPath) continue;
				if (mount.friendlyPath.startsWith(prefix)) {
					const rest = mount.friendlyPath.slice(prefix.length);
					const first = rest.split('/')[0];
					if (first) names.add(first);
				}
			}
			return [...names].sort();
		}
		return [];
	}

	getFriendlyMntEntries(): string[] {
		const names = new Set<string>([VM_MOUNT_DIR.slice('/mnt/'.length)]);
		for (const mount of this.mounts.values()) {
			if (!mount.backend.mounted || !mount.friendlyPath) continue;
			if (mount.friendlyPath.startsWith('/mnt/')) {
				const rest = mount.friendlyPath.slice('/mnt/'.length);
				const first = rest.split('/')[0];
				if (first) names.add(first);
			}
		}
		return [...names].sort();
	}

	getSupportedSchemes(): string[] {
		const schemes = new Set<string>(['file', 'trash', 'computer', 'sftp']);
		for (const mount of this.mounts.values()) {
			if (mount.backend.mounted) schemes.add(mount.scheme);
		}
		return [...schemes];
	}

	formatProcMounts(): string[] {
		const lines = ['gvfsd-fuse ' + GVFS_MOUNT_ROOT + ' fuse.gvfsd-fuse rw,nosuid,nodev 0 0'];
		for (const mount of this.listMounts()) {
			if (!mount.backend.mounted) continue;
			const mode = mount.readOnly ? 'ro' : 'rw';
			lines.push('gvfs:' + mount.key + ' ' + mount.mountPath + ' fuse.gvfs-' + mount.scheme + ' ' + mode + ',nosuid,nodev 0 0');
			if (mount.friendlyPath) {
				lines.push('gvfs:' + mount.key + ' ' + mount.friendlyPath + ' fuse.gvfs-' + mount.scheme + ' ' + mode + ',nosuid,nodev 0 0');
			}
		}
		return lines;
	}

	refreshMounts(): void {
		this.emitMounts();
	}

	subscribeMounts(listener: (mounts: GVfsMount[]) => void): () => void {
		this.mountListeners.add(listener);
		return () => {
			this.mountListeners.delete(listener);
		};
	}

	subscribeChanges(listener: (event: GVfsChangeEvent) => void): () => void {
		this.changeListeners.add(listener);
		return () => {
			this.changeListeners.delete(listener);
		};
	}

	private emitMounts(): void {
		const snapshot = this.listMounts();
		for (const listener of this.mountListeners) {
			try {
				listener(snapshot);
			} catch {
				// isolate subscriber errors
			}
		}
	}

	private emitChange(event: GVfsChangeEvent): void {
		for (const listener of this.changeListeners) {
			try {
				listener(event);
			} catch {
				// isolate subscriber errors
			}
		}
	}
}

export const gvfsManager = new GVfsManager();
