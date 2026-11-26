// The C kernel's filesystem as the server native programs use: the object
// src/dom/nativeFs.ts's createNativeFs () returns (NativeFsServer), served by
// the C code (build/vibeos-kfs.mjs) in kfs-worker.mjs instead of by
// nativeFs.ts. src/dom/nativeFs.ts's createKernelFs () starts it when the
// page asks for it (?kernel=c or localStorage vibeos.kernel = c).
//
// /home/user is the OPFS store guestFs.ts keeps for the vibeOS side (the
// same directory, journal and Web Lock), so both sides see one home. /tmp is
// the C kernel's own memory: native programs share it, the vibeOS side's
// /tmp is another tree.
//
// What nativeFs.ts does for the vibeOS side, this does too: before the
// layout reads or changes a path under /home/user, native writes still in
// memory are flushed; the layout's change events under /home/user are passed
// to the C kernel (new numbers for moved paths, removed paths unlinked, a
// reload for open files written elsewhere).
//
// hold () must answer at once (proc-kernel.mjs uses its answer while it
// starts a process), so the handles and their holders are mirrored here
// from the replies; the C kernel gets the same calls, in order.
//
// Nothing here calls navigator.storage.persist () or waits on a storage
// permission.

import { startKernelFs } from './kfs.mjs';

const HOME = '/home/user';
const TMP = '/tmp';
const OP_OPEN = 11;
const OP_CLOSE = 12;
const LOCK = 'vibeos-guest-fs';
const skelStamp = HOME + '/.config/vibeos/native-skel';
const under = (path, prefix) => path === prefix || path.startsWith(prefix + '/');
const mounted = (path) => typeof path === 'string' && (under(path, HOME) || under(path, TMP));
const parentOf = (path) => path.slice(0, path.lastIndexOf('/')) || '/';

// store and lock are the OPFS directory and Web Lock of the home store: the
// OPFS root and guestFs.ts's lock unless a test gives its own
export const createKernelNativeFs = async ({ layout, user, log, store = '', lock = LOCK }) => {
	// the change counter (genBuffer, what processes compare their caches to),
	// whether native writes wait for a flush, and reloads; the worker keeps
	// them current before it answers
	const genBuffer = new SharedArrayBuffer(12);
	const state = new Int32Array(genBuffer);
	const kfs = await startKernelFs({
		module: new URL('../build/vibeos-kfs.mjs', import.meta.url).href,
		wasm: new URL('../build/vibeos-kfs.wasm', import.meta.url).href,
		state: genBuffer,
	});
	const mountedAt = await kfs.call('mount', store, lock);
	if (mountedAt < 0) {
		kfs.terminate();
		throw new Error('the C kernel could not mount the home store (' + mountedAt + ')');
	}
	const mounts = await kfs.call('mounts');
	const stats = {
		requests: 0,
		flushes: 0,
		get reloads() {
			return Atomics.load(state, 2);
		},
	};

	// the handles and their holders, as the C kernel has them
	const handles = new Map();
	const closeMirror = (h, pid) => {
		const holders = handles.get(h);
		if (!holders || !holders.delete(pid) || holders.size > 0) return;
		handles.delete(h);
	};

	const request = (pid, op, a, b, payload) => {
		stats.requests++;
		return kfs.call('request', pid, op, a, b, payload ?? null).then(
			(reply) => {
				if (op === OP_OPEN && reply.value > 0) handles.set(reply.value, new Set([pid]));
				else if (op === OP_CLOSE) closeMirror(a, pid);
				return reply;
			},
			(error) => {
				log('native-fs: FAIL operation ' + op + ' of pid ' + pid + ' in the C kernel: ' + (error?.message ?? error));
				return { value: -29 };
			}
		);
	};
	const hold = (h, pid) => {
		const holders = handles.get(h);
		if (!holders) return false;
		holders.add(pid);
		kfs.call('hold', h, pid).then(
			(held) => {
				if (!held) log('native-fs: the C kernel has no handle ' + h + ' for pid ' + pid);
			},
			() => undefined
		);
		return true;
	};
	// in order behind the requests the process sent before it ended
	const releaseAll = (pid) => {
		kfs.call('releaseAll', pid).then(
			() => {
				for (const h of [...handles.keys()]) closeMirror(h, pid);
			},
			() => undefined
		);
	};
	const flush = async () => {
		stats.flushes++;
		await kfs.call('flush');
	};

	// ---- the vibeOS side

	// the layout flushes native writes before anyone else reads or changes
	// a path under /home/user
	const flushing =
		(method, ...indexes) =>
		(...args) => {
			if (!Atomics.load(state, 1)) return method(...args);
			const targets = indexes
				.map((index) => args[index])
				.filter((value) => typeof value === 'string')
				.map((path) => (path.startsWith('/') ? path : '/' + path))
				.filter((path) => under(path, HOME) || under(HOME, path));
			if (!targets.length) return method(...args);
			return (async () => {
				for (const path of targets) await kfs.call('flushPath', under(HOME, path) ? HOME : path).catch(() => undefined);
				return method(...args);
			})();
		};
	const wrap = (name, ...indexes) => {
		const method = layout[name];
		if (typeof method !== 'function') return;
		layout[name] = flushing(method.bind(layout), ...indexes);
	};
	wrap('readFile', 0);
	wrap('readFileBytes', 0);
	wrap('writeFile', 0);
	wrap('writeFileBytes', 0);
	wrap('openHandle', 0);
	wrap('stat', 0);
	wrap('lstat', 0);
	wrap('rm', 0);
	wrap('rename', 0, 1);

	// changes from the vibeOS side under /home/user (its /tmp is not this one)
	layout.subscribe?.((event) => {
		const path = event.path;
		const previous = event.previousPath;
		if (!under(path, HOME) && !(previous && under(previous, HOME))) return;
		const type = event.type === 'rename' && previous ? 1 : event.type === 'rm' ? 2 : 0;
		kfs.call('outside', type, path, previous ?? '').catch(() => undefined);
	});
	window.addEventListener('pagehide', () => {
		void flush().catch(() => undefined);
	});

	// the session page's own file access: paths under the mounts go to the C
	// kernel, others to the vibeOS layout, as nativeFs.ts's page () has them
	const page = async (op, path, data) => {
		if(op==='rename'){
			const destination=typeof data==='string'?data:data?.destination;
			if(mounted(path)!==mounted(destination))throw Object.assign(Error('EXDEV: '+path),{errno:75,code:'EXDEV'});
		}
		if(op==='copy'&&!mounted(path)&&mounted(data?.destination)){
			if(data.overwrite!==false)throw Object.assign(Error('EINVAL: '+path),{errno:28,code:'EINVAL'});
			const st=await (data.noFollowSource?layout.lstat(path,user):layout.stat(path,user));
			const type=st.mode&0o170000;
			if(type===0o120000)throw Object.assign(Error('ELOOP: '+path),{errno:32,code:'ELOOP'});
			if(type!==0o100000)throw Object.assign(Error('EINVAL: '+path),{errno:28,code:'EINVAL'});
			return kfs.call('page','create',data.destination,{exclusive:true,mode:data.mode??(st.mode&0o777),bytes:await layout.readFileBytes(path,user)});
		}
		if (op==='statfs'&&mounted(path)){
			const attr=await kfs.call('page','stat',path,{follow:true});
			const id=attr.filesystemId;
			const unknown={type:id,filesystemId:id,totalBytes:null,freeBytes:null,availableBytes:null,maxNameLength:255};
			if(id!=='opfs')return unknown;
			const estimate=await navigator.storage.estimate();
			if(typeof estimate.quota!=='number'||typeof estimate.usage!=='number')return unknown;
			const free=Math.max(0,estimate.quota-estimate.usage);
			return {...unknown,totalBytes:estimate.quota,freeBytes:free,availableBytes:free,usedBytes:estimate.usage,capacityScope:'origin'};
		}
		if (mounted(path)) return kfs.call('page', op, path, data instanceof Uint8Array ? data : (data ?? null));
		const encoder = new TextEncoder();
		switch (op) {
			case 'read':
				return layout.readFileBytes(path, user);
			case 'text':
				return layout.readFile(path, user);
			case 'write':
			case 'append': {
				const bytes = typeof data === 'string' ? encoder.encode(data) : new Uint8Array(data ?? []);
				await layout.mkdir(parentOf(path), { recursive: true }, user);
				let previous = new Uint8Array(0);
				if (op === 'append') previous = await layout.readFileBytes(path, user).catch(() => new Uint8Array(0));
				const joined = new Uint8Array(previous.length + bytes.length);
				joined.set(previous);
				joined.set(bytes, previous.length);
				await layout.writeFileBytes(path, joined, user);
				return bytes.length;
			}
			case 'list':
				return (await layout.readdir(path, user)).sort();
			case 'lstat':
			case 'stat': {
				const st = await (op==='stat'&&data?.follow===true?layout.stat(path,user):layout.lstat(path,user));
				const type = st.mode & 0o170000;
				return { ...st, inode:st.ino, filesystemId:'rootfs', atime:st.atimeMs,mtime:st.mtimeMs,ctime:st.ctimeMs,type: type === 0o040000 ? 'dir' : type === 0o120000 ? 'link' : 'file' };
			}
			case 'exists':
				return layout.exists(path, user);
			case 'mkdir':
				await layout.mkdir(path, { recursive: true }, user);
				return 0;
			case 'unlink':
			case 'rmdir':
				await layout.rm(path, undefined, user);
				return 0;
			case 'rename':
				await layout.rename(path, String(data), user);
				return 0;
			default:
				throw new Error('unknown fs operation ' + op + ' outside the C kernel mounts');
		}
	};

	// nativeFs.ts's applySkel (), on the C kernel
	const applySkel = async (skel) => {
		if (await page('exists', skelStamp)) return;
		const created = [];
		for (const dir of skel.dirs) {
			if (!dir || dir.includes('/')) continue;
			const path = HOME + '/' + dir;
			if (await page('exists', path)) continue;
			await page('mkdir', path);
			created.push(dir);
			for (const [name, bytes] of Object.entries(skel.files)) {
				if (!name.startsWith(dir + '/') || name.slice(dir.length + 1).includes('/')) continue;
				await page('write', HOME + '/' + name, bytes);
				created.push(name);
			}
		}
		const userDirs = skel.files['.config/user-dirs.dirs'];
		const userDirsPath = HOME + '/.config/user-dirs.dirs';
		if (userDirs && !(await page('exists', userDirsPath))) {
			await page('write', userDirsPath, userDirs);
			created.push('.config/user-dirs.dirs');
		}
		await page('write', skelStamp, 'applied ' + new Date().toISOString() + '\n');
		await flush();
		log('native-fs: home directory skeleton applied (' + (created.length ? created.join(', ') : 'nothing missing') + ')');
	};

	log('native-fs: /home/user and /tmp are served by the C kernel (wasm/vibeos-kernel)');
	return { genBuffer, mounts: () => mounts, request, hold, releaseAll, page, flush, applySkel, stats, diagnostics: () => ({pending:kfs.pending(), state:Array.from(state)}), terminate: kfs.terminate };
};
