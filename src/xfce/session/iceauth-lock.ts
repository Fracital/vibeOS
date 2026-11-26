// libICE 1.1.2 authutil.c IceLockAuthFile/IceUnlockAuthFile,
// including the vibeOS __EMSCRIPTEN__ O_EXCL patch. See iceauth.LICENSE.
import type { IceAuthLock } from './iceauth.ts';
export interface IceLockFileSystem {
	stat(path: string): Promise<{ ctime: number }>;
	create(path: string, options: { exclusive: boolean; mode: number }): Promise<void>;
	unlink(path: string): Promise<void>;
}
function errno(error: unknown): string {
	return typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : String(error);
}
function delay(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) { reject(Error('aborted')); return; }
		const abort = () => { clearTimeout(timer); reject(Error('aborted')); };
		const timer = setTimeout(() => { signal?.removeEventListener('abort',abort); resolve(); },ms);
		signal?.addEventListener('abort',abort,{once:true});
	});
}
export function createIceAuthLocks(fs: IceLockFileSystem, now = Date.now, sleep = delay): IceAuthLock {
	const remove = async (file: string) => { try { await fs.unlink(file); } catch { /* unlink result ignored upstream */ } };
	const breakLock = async (path: string) => {
		if (new TextEncoder().encode(path).length > 1022) return;
		await remove(path+'-c'); await remove(path+'-l');
	};
	return {
		break: breakLock,
		async acquire(path, retries, timeout, dead, signal) {
			if (new TextEncoder().encode(path).length > 1022) throw Error('error');
			const creat = path+'-c', lock = path+'-l';
			let exists;
			try { exists = await fs.stat(creat); } catch { /* no lock */ }
			if (exists && (dead === 0 || now()/1000 - exists.ctime/1000 > dead)) await breakLock(path);
			let created = false;
			while (retries > 0) {
				if (signal?.aborted) throw Error('aborted');
				if (!created) {
					try { await fs.create(creat,{exclusive:false,mode:0o666}); created = true; }
					catch (error) { if (!errno(error).includes('EACCES')) throw Error('error'); }
				}
				if (created) {
					try {
						await fs.create(lock,{exclusive:true,mode:0o666});
						let released = false;
						return async () => { if (!released) { released = true; await breakLock(path); } };
					} catch (error) {
						const code = errno(error);
						if (code.includes('ENOENT')) { created = false; continue; }
						if (!code.includes('EEXIST')) throw Error('error');
					}
				}
				await sleep(timeout*1000,signal);
				retries--;
			}
			throw Error('timeout');
		},
	};
}
