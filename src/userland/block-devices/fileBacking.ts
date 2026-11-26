// File System Access and OPFS both expose FileSystemFileHandle. A selected
// File without a writable handle is a read-only image, not a physical disk.
import { fsError } from '../../dom/guestFs';
import type { BlockBacking } from './blockRegistry';

export const openImageBacking = async (
	handle: FileSystemFileHandle,
	name: string,
	readOnly = true
): Promise<BlockBacking> => {
	const size = (await handle.getFile()).size;
	let tail: Promise<void> = Promise.resolve();
	const exclusive = <T>(operation: () => Promise<T>): Promise<T> => {
		const result = tail.then(operation);
		tail = result.then(() => undefined, () => undefined);
		return result;
	};
	const check = (file: File): void => {
		if (file.size !== size) throw fsError('EIO', 'image changed size', name);
	};
	const range = (offset: number, length: number): void => {
		if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset > size || length > size - offset)
			throw fsError('EINVAL', 'image range', name);
	};
	return {
		name,
		size,
		readOnly,
		read: (offset, length) => exclusive(async () => {
			range(offset, length);
			const file = await handle.getFile();
			check(file);
			return new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
		}),
		write: (offset, bytes) => exclusive(async () => {
			if (readOnly) throw fsError('EROFS', 'write', name);
			range(offset, bytes.length);
			check(await handle.getFile());
			const stream = await handle.createWritable({ keepExistingData: true });
			try {
				await stream.write({ type: 'write', position: offset, data: new Uint8Array(bytes) });
				await stream.close();
			} catch (error) {
				await stream.abort().catch(() => undefined);
				throw error;
			}
		}),
		flush: () => tail,
	};
};

// Firefox can select an ordinary image with input[type=file]. The resulting
// File is a snapshot, not a writable handle or a physical block device.
export const openBlobBacking = (file: Blob, name: string): BlockBacking => ({
	name,
	size: file.size,
	readOnly: true,
	read: async (offset, length) => {
		if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset > file.size || length > file.size - offset)
			throw fsError('EINVAL', 'image range', name);
		return new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
	},
	write: async () => { throw fsError('EROFS', 'write', name); },
	flush: async () => {},
});
