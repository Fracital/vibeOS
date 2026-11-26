// Random access to an existing guest regular file, never a host path.
import type { FSBackend } from '@nightnetwork/dusk';
import { fsError, type FSCaller } from '../../dom/guestFs';
import type { BlockBacking } from './blockRegistry';

export async function openGuestImageBacking(fs: FSBackend, path: string, caller: FSCaller, readOnly: boolean): Promise<BlockBacking> {
	const stat = await fs.stat(path, caller);
	if (!stat.isFile) throw fsError('EINVAL', 'loop backing is not regular', path);
	const {handle, size} = await fs.openHandle(path, readOnly ? 0 : 2, caller);
	const extended = stat as typeof stat & {dev?:number;ino?:number};
	const identity = extended.dev !== undefined && extended.ino !== undefined
		? 'guest:' + extended.dev + ':' + extended.ino : 'guest:' + path;
	let closed = false;
	let tail: Promise<void> = Promise.resolve();
	const serial = <T>(fn: () => Promise<T>): Promise<T> => {
		const result = tail.then(async () => {
			if (closed) throw fsError('EBADF','image',path);
			return fn();
		});
		tail = result.then(() => undefined, () => undefined);
		return result;
	};
	const range = (offset: number, length: number) => {
		if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset > size || length > size-offset)
			throw fsError('EINVAL','image range',path);
	};
	return {
		name: path, size, readOnly, identity,
		read: (offset,length) => serial(async () => {
			range(offset,length);
			const result = await fs.readHandle(handle,length,offset,caller);
			if (result.bytesRead !== length) throw fsError('EIO','short image read',path);
			return result.bytes;
		}),
		write: (offset,bytes) => serial(async () => {
			if (readOnly) throw fsError('EROFS','image write',path);
			range(offset,bytes.length);
			for (let written=0; written<bytes.length;) {
				const result=await fs.writeHandle(handle,bytes.subarray(written),offset+written,caller);
				if (result.bytesWritten<=0 || result.bytesWritten>bytes.length-written) throw fsError('EIO','short image write',path);
				written+=result.bytesWritten;
			}
		}),
		flush: () => serial(() => fs.fsyncHandle(handle,caller)),
		close: () => serial(async () => {await fs.closeHandle(handle,caller); closed=true;}),
	};
}
