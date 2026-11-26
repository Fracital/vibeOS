// Session-owned image block devices. The native and Dusk kernels must share
// one registry; no host disk enumeration or raw host device access.
import { fsError, normalizePath } from '../../dom/guestFs';

export interface BlockBacking {
	readonly size: number;
	readonly readOnly: boolean;
	readonly name: string;
	read(offset: number, length: number): Promise<Uint8Array>;
	write(offset: number, bytes: Uint8Array): Promise<void>;
	flush(): Promise<void>;
	close?(): Promise<void>;
	readonly identity?: string;
}

export interface BlockInfo {
	readonly path: string;
	readonly name: string;
	readonly major: number;
	readonly minor: number;
	readonly size: number;
	readonly sectorSize: number;
	readonly readOnly: boolean;
	readonly backingName: string;
	readonly parent?: string;
	readonly partition?: number;
	readonly offset: number;
	readonly sizeLimit?: number;
	readonly partscan?: boolean;
	readonly reference?: string;
}

export interface BlockDevice {
	readonly info: BlockInfo;
	read(offset: number, length: number): Promise<Uint8Array>;
	write(offset: number, bytes: Uint8Array): Promise<void>;
	flush(): Promise<void>;
}

export interface PartitionSpec {
	number: number;
	offset: number;
	size: number;
}

export interface MountedFilesystem {
	// Drivers own filesystem-specific operations. The kernel consumes the
	// concrete driver instance through its filesystem routing adapter.
	close(): Promise<void>;
}

export interface FilesystemDriver {
	readonly type: string;
	mount(device: BlockDevice, options: readonly string[]): Promise<MountedFilesystem>;
}

export interface MountInfo {
	source: string;
	target: string;
	type: string;
	options: readonly string[];
	filesystem: MountedFilesystem;
}

const integer = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;
const bounded = (offset: number, length: number, size: number, path: string): void => {
	if (!integer(offset) || !integer(length) || offset > size || length > size - offset)
		throw fsError('EINVAL', 'block range', path);
};

const escapeMount = (value: string): string =>
	value.replace(/[\\ \t\n]/g, (char) => '\\' + char.charCodeAt(0).toString(8).padStart(3, '0'));

export class BlockRegistry {
	private readonly devices = new Map<string, BlockDevice>();
	private readonly backings = new Map<string, BlockBacking>();
	private readonly drivers = new Map<string, FilesystemDriver>();
	private readonly mounts = new Map<string, MountInfo>();
	private readonly pending = new Set<string>();
	private readonly opens = new Set<{ info: BlockInfo; exclusive: boolean }>();
	private readonly mountOpens = new Map<string, number>();
	private readonly listeners = new Set<() => void>();

	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private changed(): void {
		for (const listener of this.listeners) {
			try { listener(); } catch (error) { console.error(error); }
		}
	}

	list(): BlockInfo[] {
		return [...this.devices.values()].map((device) => device.info).sort((a, b) => {
			const diskA = a.parent ? this.get(a.parent).info.minor : a.minor;
			const diskB = b.parent ? this.get(b.parent).info.minor : b.minor;
			return diskA - diskB || (a.partition ?? 0) - (b.partition ?? 0);
		});
	}

	get(path: string): BlockDevice {
		const device = this.devices.get(path);
		if (!device) throw fsError('ENOENT', 'block device', path);
		return device;
	}

	// Raw block opens and maintenance use leases, never a bare get() view.
	// Exclusive maintenance reserves the entire byte interval, including
	// overlapping parent/child views, while unrelated partitions remain usable.
	acquire(path: string, options: { exclusive?: boolean; readOnly?: boolean } = {}): { device: BlockDevice; release: () => void } {
		const raw = this.get(path);
		const exclusive = !!options.exclusive;
		if (this.conflicts(raw.info, exclusive)) throw fsError('EBUSY', 'open', path);
		const lease = { info: raw.info, exclusive };
		this.opens.add(lease);
		const live = (): void => {
			if (!this.opens.has(lease)) throw fsError('EBADF', 'block lease', path);
		};
		const readOnly = raw.info.readOnly || !!options.readOnly;
		const device: BlockDevice = {
			info: readOnly ? Object.freeze({ ...raw.info, readOnly: true }) : raw.info,
			read: async (offset, length) => { live(); return raw.read(offset, length); },
			write: async (offset, bytes) => {
				live();
				if (readOnly) throw fsError('EROFS', 'write', path);
				return raw.write(offset, bytes);
			},
			flush: async () => { live(); return raw.flush(); },
		};
		return { device, release: () => { this.opens.delete(lease); } };
	}

	acquireExclusive(path: string, readOnly = false): ReturnType<BlockRegistry['acquire']> {
		return this.acquire(path, { exclusive: true, readOnly });
	}

	private overlaps(a: BlockInfo, b: BlockInfo): boolean {
		return (a.parent ?? a.path) === (b.parent ?? b.path) &&
			(a.path === b.path || (a.offset < b.offset + b.size && b.offset < a.offset + a.size));
	}

	private conflicts(info: BlockInfo, exclusive: boolean): boolean {
		for (const path of this.pending) {
			const pending = this.devices.get(path);
			if (pending && this.overlaps(info, pending.info)) return true;
		}
		for (const mount of this.mounts.values())
			if (this.overlaps(info, this.get(mount.source).info)) return true;
		for (const open of this.opens)
			if ((exclusive || open.exclusive) && this.overlaps(info, open.info)) return true;
		return false;
	}

	private busy(path: string): boolean {
		return this.conflicts(this.get(path).info, true);
	}

	attachLoop(backing: BlockBacking, options: { number?: number; offset?: number; size?: number; sectorSize?: number; readOnly?: boolean; partscan?: boolean; reference?: string } = {}): BlockInfo {
		let number = options.number ?? 0;
		if (options.number === undefined) while (this.devices.has('/dev/loop' + number)) number++;
		// Linux loop disks use major 7; partition extended devts use major 259.
		if (!integer(number) || number > 4095) throw fsError('EINVAL', 'loop number');
		const name = 'loop' + number;
		const path = '/dev/' + name;
		if (this.devices.has(path)) throw fsError('EBUSY', 'attach', path);
		if (backing.identity && [...this.backings.values()].some(value => value.identity === backing.identity))
			throw fsError('EBUSY', 'image already attached', backing.name);
		const offset = options.offset ?? 0;
		const sectorSize = options.sectorSize ?? 512;
		if (![512, 1024, 2048, 4096].includes(sectorSize)) throw fsError('EINVAL', 'sector size', path);
		const size = options.size ?? Math.floor((backing.size - offset) / sectorSize) * sectorSize;
		bounded(offset, size, backing.size, path);
		if (offset % sectorSize || size % sectorSize) throw fsError('EINVAL', 'loop alignment', path);
		const info = Object.freeze({ path, name, major: 7, minor: number, size, sectorSize, readOnly: backing.readOnly || !!options.readOnly, backingName: backing.name, offset, sizeLimit: options.size ?? 0, partscan: !!options.partscan, reference: options.reference });
		this.devices.set(path, this.view(info, backing, offset));
		this.backings.set(path, backing);
		this.changed();
		return info;
	}

	private view(info: BlockInfo, backing: Pick<BlockBacking, 'read' | 'write' | 'flush'>, offset: number): BlockDevice {
		const live = (): void => {
			if (this.devices.get(info.path)?.info !== info) throw fsError('ENOENT', 'block device', info.path);
		};
		return {
			info,
			read: async (at, length) => {
				live();
				if (!integer(at) || !integer(length)) throw fsError('EINVAL', 'read', info.path);
				if (at >= info.size) return new Uint8Array();
				return backing.read(offset + at, Math.min(length, info.size - at));
			},
			write: async (at, bytes) => {
				live();
				if (info.readOnly) throw fsError('EROFS', 'write', info.path);
				bounded(at, bytes.length, info.size, info.path);
				await backing.write(offset + at, bytes);
			},
			flush: async () => {
				live();
				await backing.flush();
			},
		};
	}

	setPartitions(path: string, partitions: readonly PartitionSpec[]): void {
		const parent = this.get(path);
		if (parent.info.parent) throw fsError('EINVAL', 'partition', path);
		const old = this.list().filter((info) => info.parent === path);
		if (this.busy(path) || old.some((info) => this.busy(info.path))) throw fsError('EBUSY', 'partition', path);
		const numbers = new Set<number>();
		const sorted = [...partitions].sort((a, b) => a.offset - b.offset);
		let end = 0;
		for (const part of sorted) {
			bounded(part.offset, part.size, parent.info.size, path);
			if (!integer(part.number) || part.number < 1 || part.number > 255 || numbers.has(part.number) ||
				!part.size || part.offset < end || part.offset % parent.info.sectorSize || part.size % parent.info.sectorSize)
				throw fsError('EINVAL', 'partition', path);
			numbers.add(part.number);
			end = part.offset + part.size;
		}
		for (const info of old) this.devices.delete(info.path);
		for (const part of sorted) {
			const name = parent.info.name + 'p' + part.number;
			const info = Object.freeze({ ...parent.info, path: '/dev/' + name, name, major: 259, minor: parent.info.minor * 256 + part.number,
				parent: path, partition: part.number, size: part.size, offset: parent.info.offset + part.offset });
			this.devices.set(info.path, this.view(info, parent, part.offset));
		}
		this.changed();
	}

	async detachLoop(path: string): Promise<void> {
		const device = this.get(path);
		const children = this.list().filter((info) => info.parent === path);
		if (device.info.parent) throw fsError('EINVAL', 'detach', path);
		if (this.busy(path) || children.some((info) => this.busy(info.path))) throw fsError('EBUSY', 'detach', path);
		this.pending.add(path);
		for (const child of children) this.pending.add(child.path);
		try {
			await device.flush();
			await this.backings.get(path)?.close?.();
			this.backings.delete(path);
			for (const child of children) this.devices.delete(child.path);
			this.devices.delete(path);
		} finally {
			this.pending.delete(path);
			for (const child of children) this.pending.delete(child.path);
		}
		this.changed();
	}

	registerDriver(driver: FilesystemDriver): void {
		if (this.drivers.has(driver.type)) throw fsError('EEXIST', 'register filesystem', driver.type);
		this.drivers.set(driver.type, driver);
	}

	listMounts(): MountInfo[] {
		return [...this.mounts.values()];
	}

	async mount(source: string, target: string, type: string, options: readonly string[] = []): Promise<MountInfo> {
		const device = this.get(source);
		const driver = this.drivers.get(type);
		if (!driver) throw fsError('ENOSYS', 'mount', type);
		if (!target.startsWith('/')) throw fsError('EINVAL', 'mount', target);
		target = normalizePath(target);
		if (this.mounts.has(target) || this.pending.has(target) || this.pending.has(source))
			throw fsError('EBUSY', 'mount', target);
		if (this.busy(source)) throw fsError('EBUSY', 'mount', source);
		const readOnly = device.info.readOnly || options.includes('ro');
		const flags = Object.freeze([readOnly ? 'ro' : 'rw', ...options.filter((flag) => flag !== 'ro' && flag !== 'rw')]);
		this.pending.add(source);
		this.pending.add(target);
		try {
			const exposed = readOnly ? { ...device, info: Object.freeze({ ...device.info, readOnly: true }), write: async () => { throw fsError('EROFS', 'write', source); } } : device;
			const filesystem = await driver.mount(exposed, flags);
			const info = Object.freeze({ source, target, type, options: flags, filesystem });
			this.mounts.set(target, info);
			this.changed();
			return info;
		} finally {
			this.pending.delete(source);
			this.pending.delete(target);
		}
	}

	// Resolve by longest mountpoint. The kernel must hold this lease for each
	// in-flight path operation and until every mounted file handle is closed.
	acquireMount(path: string): { mount: MountInfo; relativePath: string; release: () => void } | undefined {
		path = normalizePath(path);
		const mount = this.listMounts().filter((entry) => entry.target === '/' || path === entry.target ||
			path.startsWith(entry.target + '/')).sort((a, b) => b.target.length - a.target.length)[0];
		if (!mount) return undefined;
		if (this.pending.has(mount.target)) throw fsError('EBUSY', 'mount lookup', path);
		this.mountOpens.set(mount.target, (this.mountOpens.get(mount.target) ?? 0) + 1);
		let released = false;
		return {
			mount,
			relativePath: mount.target === '/' ? path : path.slice(mount.target.length) || '/',
			release: () => {
				if (released) return;
				released = true;
				const count = this.mountOpens.get(mount.target)! - 1;
				if (count) this.mountOpens.set(mount.target, count);
				else this.mountOpens.delete(mount.target);
			},
		};
	}

	async unmount(target: string): Promise<void> {
		target = normalizePath(target);
		const mount = this.mounts.get(target);
		if (!mount) throw fsError('EINVAL', 'umount', target);
		if (this.pending.has(target) || this.mountOpens.has(target) || this.listMounts().some((entry) =>
			entry.target !== target && (target === '/' || entry.target.startsWith(target + '/'))))
			throw fsError('EBUSY', 'umount', target);
		this.pending.add(target);
		this.pending.add(mount.source);
		try {
			await mount.filesystem.close();
			this.mounts.delete(target);
			this.changed();
			await this.get(mount.source).flush();
		} finally {
			this.pending.delete(target);
			this.pending.delete(mount.source);
		}
	}

	procPartitions(): string {
		return 'major minor  #blocks  name\n\n' + this.list().map((info) =>
			String(info.major).padStart(4) + '  ' + String(info.minor).padStart(7) + ' ' + String(Math.floor(info.size / 1024)).padStart(10) + ' ' + info.name + '\n').join('');
	}

	procMounts(): string {
		return this.listMounts().map((mount) => [mount.source, mount.target, mount.type, mount.options.join(',')].map(escapeMount).join(' ') + ' 0 0\n').join('');
	}

	sysBlock(): Record<string, string | null> {
		const tree: Record<string, string | null> = { '/sys/block': null };
		for (const info of this.list()) {
			const path = '/sys/block/' + (info.parent ? this.get(info.parent).info.name + '/' : '') + info.name;
			tree[path] = null;
			tree[path + '/dev'] = info.major + ':' + info.minor + '\n';
			tree[path + '/size'] = info.size / 512 + '\n';
			tree[path + '/ro'] = Number(info.readOnly) + '\n';
			if (info.parent) {
				tree[path + '/partition'] = info.partition + '\n';
				tree[path + '/start'] = (info.offset - this.get(info.parent).info.offset) / 512 + '\n';
			} else {
				tree[path + '/queue'] = null;
				tree[path + '/queue/logical_block_size'] = info.sectorSize + '\n';
				tree[path + '/loop'] = null;
				tree[path + '/loop/backing_file'] = info.backingName + '\n';
				tree[path + '/loop/offset'] = info.offset + '\n';
			}
		}
		return tree;
	}
}
