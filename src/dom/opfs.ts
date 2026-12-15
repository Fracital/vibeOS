// Safe OPFS access with an ephemeral in-memory FileSystemDirectoryHandle fallback.
// Firefox Private Browsing and Enhanced Tracking Protection reject
// navigator.storage.getDirectory() with DOMException (SecurityError).

let opfsWarned = false;

const domError = (name: string, message = name): DOMException => new DOMException(message, name);

const toBytes = async (chunk: unknown): Promise<Uint8Array> => {
	if (typeof chunk === 'string') return new TextEncoder().encode(chunk);
	if (chunk instanceof Uint8Array) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength).slice();
	if (ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength).slice();
	if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk).slice();
	if (typeof Blob !== 'undefined' && chunk instanceof Blob) return new Uint8Array(await chunk.arrayBuffer());
	if (chunk && typeof chunk === 'object' && 'type' in chunk) {
		const typed = chunk as { type?: string; data?: unknown };
		if (typed.type === 'write' && 'data' in typed) return toBytes(typed.data);
	}
	return new Uint8Array(0);
};

class MemoryFileHandle {
	readonly kind = 'file' as const;
	readonly name: string;
	private data: Uint8Array = new Uint8Array(0);
	private lastModified: number = Date.now();

	constructor(name: string) {
		this.name = name;
	}

	async isSameEntry(other: FileSystemHandle): Promise<boolean> {
		return (other as unknown) === this;
	}

	async getFile(): Promise<File> {
		const copy = new Uint8Array(this.data.byteLength);
		copy.set(this.data);
		return new File([copy], this.name, { lastModified: this.lastModified });
	}

	async createWritable(): Promise<FileSystemWritableFileStream> {
		const chunks: Uint8Array[] = [];
		let closed = false;
		const writable = {
			write: async (data: FileSystemWriteChunkType): Promise<void> => {
				if (closed) throw domError('InvalidStateError', 'Writable stream is already closed');
				chunks.push(await toBytes(data));
			},
			seek: async (): Promise<void> => {},
			truncate: async (size: number): Promise<void> => {
				if (closed) throw domError('InvalidStateError', 'Writable stream is already closed');
				if (size <= 0) {
					chunks.length = 0;
				}
			},
			close: async (): Promise<void> => {
				if (closed) return;
				closed = true;
				const total = chunks.reduce((sum, part) => sum + part.byteLength, 0);
				const next = new Uint8Array(total);
				let offset = 0;
				for (const part of chunks) {
					next.set(part, offset);
					offset += part.byteLength;
				}
				this.data = next;
				this.lastModified = Date.now();
			},
			abort: async (): Promise<void> => {
				closed = true;
				chunks.length = 0;
			},
		};
		return writable as unknown as FileSystemWritableFileStream;
	}
}

class MemoryDirectoryHandle {
	readonly kind = 'directory' as const;
	readonly name: string;
	private readonly children = new Map<string, MemoryDirectoryHandle | MemoryFileHandle>();

	constructor(name: string) {
		this.name = name;
	}

	async isSameEntry(other: FileSystemHandle): Promise<boolean> {
		return (other as unknown) === this;
	}

	async getDirectoryHandle(name: string, options: FileSystemGetDirectoryOptions = {}): Promise<FileSystemDirectoryHandle> {
		const existing = this.children.get(name);
		if (existing?.kind === 'directory') return existing as unknown as FileSystemDirectoryHandle;
		if (existing) throw domError('TypeMismatchError');
		if (!options.create) throw domError('NotFoundError');
		const created = new MemoryDirectoryHandle(name);
		this.children.set(name, created);
		return created as unknown as FileSystemDirectoryHandle;
	}

	async getFileHandle(name: string, options: FileSystemGetFileOptions = {}): Promise<FileSystemFileHandle> {
		const existing = this.children.get(name);
		if (existing?.kind === 'file') return existing as unknown as FileSystemFileHandle;
		if (existing) throw domError('TypeMismatchError');
		if (!options.create) throw domError('NotFoundError');
		const created = new MemoryFileHandle(name);
		this.children.set(name, created);
		return created as unknown as FileSystemFileHandle;
	}

	async removeEntry(name: string, options: FileSystemRemoveOptions = {}): Promise<void> {
		const existing = this.children.get(name);
		if (!existing) throw domError('NotFoundError');
		if (existing.kind === 'directory' && existing.children.size > 0 && !options.recursive) {
			throw domError('InvalidModificationError');
		}
		this.children.delete(name);
	}

	async resolve(possibleDescendant: FileSystemHandle): Promise<string[] | null> {
		if ((possibleDescendant as unknown) === this) return [];
		for (const [childName, child] of this.children) {
			if ((child as unknown) === possibleDescendant) return [childName];
			if (child.kind === 'directory') {
				const nested = await child.resolve(possibleDescendant);
				if (nested) return [childName, ...nested];
			}
		}
		return null;
	}

	async *entries(): AsyncIterableIterator<[string, FileSystemHandle]> {
		for (const [childName, child] of [...this.children]) {
			yield [childName, child as unknown as FileSystemHandle];
		}
	}

	async *keys(): AsyncIterableIterator<string> {
		for (const childName of [...this.children.keys()]) {
			yield childName;
		}
	}

	async *values(): AsyncIterableIterator<FileSystemHandle> {
		for (const child of [...this.children.values()]) {
			yield child as unknown as FileSystemHandle;
		}
	}

	[Symbol.asyncIterator](): AsyncIterableIterator<[string, FileSystemHandle]> {
		return this.entries();
	}
}

export const createMemoryDirectoryHandle = (name = ''): FileSystemDirectoryHandle =>
	new MemoryDirectoryHandle(name) as unknown as FileSystemDirectoryHandle;

export const safeGetOpfsDirectory = async (): Promise<FileSystemDirectoryHandle | null> => {
	if (typeof navigator === 'undefined' || !navigator.storage || typeof navigator.storage.getDirectory !== 'function') {
		return null;
	}
	try {
		return await navigator.storage.getDirectory();
	} catch (error) {
		if (!opfsWarned) {
			opfsWarned = true;
			console.warn('vibeOS: OPFS unavailable; falling back to ephemeral in-memory filesystem', error);
		}
		return null;
	}
};

export const resetOpfsWarningForTests = (): void => {
	opfsWarned = false;
};
