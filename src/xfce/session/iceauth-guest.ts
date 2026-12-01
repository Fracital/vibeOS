// Actual guest filesystem adapter. NativeFsServer.request is the same
// VKFILES protocol as wasm programs; MKNOD creates exclusively in the
// kernel, not a separate JavaScript lock table. Works with the async
// kernel Worker proxy and the pre-0e in-process filesystem.
import { AuthorityWriteError, type IceAuthServices } from './iceauth.ts';
import { createIceAuthLocks } from './iceauth-lock.ts';
import { encode } from './cli.ts';
interface Attr {
	ino: number;
	mode: number;
	size: number;
	mtime?: number;
	mtimeMs?: number;
	ctime?: number;
	ctimeMs?: number;
}
export interface GuestAuthorityFs {
	page(op: string, path: string, data?: unknown): unknown | Promise<unknown>;
	request(pid: number, op: number, a: number, b: number, payload: Uint8Array): { value: number; bytes?: Uint8Array } | Promise<{ value: number; bytes?: Uint8Array }>;
}
const MKNOD = 4; // VKFILES.OP.MKNOD
const S_IFREG = 0o100000, S_IFDIR = 0o040000, S_IFMT = 0o170000;
function requestBytes(args: Record<string, unknown>): Uint8Array {
	const bytes = encode(JSON.stringify(args));
	const payload = new Uint8Array(4 + bytes.length);
	new DataView(payload.buffer).setUint32(0, bytes.length, true);
	payload.set(bytes, 4);
	return payload;
}
function requestError(value: number): Error {
	const code = ({2:'EACCES',20:'EEXIST',44:'ENOENT',54:'ENOTDIR',31:'EISDIR',28:'EINVAL',69:'EROFS'} as Record<number,string>)[-value] ?? 'EIO';
	return Object.assign(Error(code), {code, errno:-value});
}
export function createIceAuthGuestServices(server: GuestAuthorityFs, pid: number): IceAuthServices {
	const stat = async (path: string): Promise<Attr> => await server.page('stat',path) as Attr;
	const create = async (path: string, options: {exclusive: boolean; mode: number}) => {
		const slash = path.lastIndexOf('/');
		const parent = await stat(path.slice(0,slash) || '/') as Attr & {filesystemId?: string};
		if (!Number.isInteger(parent.ino)) throw Error('Guest filesystem inode is unavailable');
		const name = path.slice(slash+1);
		// The C kernel serves only its mounts (/home/user, /tmp); a rootfs
		// directory such as /usr/share has a page-side layout inode that the
		// kernel's MKNOD does not know, which failed every lock there with
		// "error in locking authority file" while the wasm iceauth, whose
		// rootfs calls reach the same layout, creates the file. Rootfs files
		// are created through that layout. The existence check and the write
		// are two calls, so another guest's create can land between them;
		// that window is the one difference from O_EXCL.
		if (parent.filesystemId === 'rootfs') {
			let exists = true;
			try { await stat(path); } catch (error) {
				if ((error as {code?: string})?.code !== 'ENOENT' && !String(error).includes('ENOENT')) throw error;
				exists = false;
			}
			if (exists && options.exclusive) throw requestError(-20);
			if (!exists) await server.page('write',path,new Uint8Array());
			return;
		}
		const reply = await server.request(pid,MKNOD,0,0,requestBytes({dir:parent.ino,name,mode:S_IFREG | options.mode}));
		if (reply.value < 0) {
			if (reply.value === -20 && !options.exclusive) {
				await server.page('write',path,new Uint8Array());
				return;
			}
			throw requestError(reply.value);
		}
	};
	const unlink = async (path: string) => { await server.page('unlink',path); };
	const writePrivate = async (path: string, bytes: Uint8Array) => {
		await create(path,{exclusive:false,mode:0o600});
		await server.page('write',path,bytes);
	};
	return {
		async replaceAuthority(path,bytes){
			// The guest has no hard links: libICE falls back to rename.
			const temporary=path+'-n';
			try{await unlink(temporary);}catch{}
			try{await create(temporary,{exclusive:true,mode:0o600});}
			catch(error){throw new AuthorityWriteError('open',error);}
			try{await server.page('write',temporary,bytes);}
			catch(error){throw new AuthorityWriteError('write',error);}
			// Preserve the upstream recovery file when installing it fails.
			try{await unlink(path);}catch{}
			try{await server.page('rename',temporary,path);}
			catch(error){throw new AuthorityWriteError('replace',error);}
		},
		locks: createIceAuthLocks({
			async stat(path) {
				const value = await stat(path);
				const ctime = value.ctime ?? value.ctimeMs;
				if (ctime === undefined) throw Error('Guest ctime unavailable');
				return {ctime};
			},
			create, unlink,
		}),
		fs: {
			async stat(path) {
				const value = await stat(path);
				return { size:value.size, mtime:value.mtime ?? value.mtimeMs ?? 0,
					directory:(value.mode & S_IFMT) === S_IFDIR, readonly:(value.mode & 0o200) === 0 };
			},
			async readFile(path) { return await server.page('read',path) as Uint8Array; },
			writeFile: writePrivate,
			async writeFileAtomic(path,bytes) {
				// iceauth's upstream -n temporary file, protected by the -l
				// authority lock. Create the inode with 0600 before writing.
				const temporary = path+'-n';
				try { await unlink(temporary); } catch {}
				await create(temporary,{exclusive:true,mode:0o600});
				try {
					await server.page('write',temporary,bytes);
					await server.page('rename',temporary,path);
				} catch(error) {
					try { await unlink(temporary); } catch {}
					throw error;
				}
			},
		},
	};
}
