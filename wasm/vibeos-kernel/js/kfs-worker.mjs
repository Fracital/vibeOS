// The worker that runs the C kernel's filesystem (build/vibeos-kfs.mjs).
// Every C store call (src/driver_web.c) goes to opfs-worker.mjs and this
// worker blocks on Atomics.wait until the answer is in the shared reply
// area, so a C call has its answer before it returns. The page talks to
// this worker with messages; see kfs.mjs for the page's side.
//
// The page needs cross-origin isolation (COOP same-origin, COEP
// require-corp) for SharedArrayBuffer.
//
// Messages in: { init: { port, module, wasm, state } } once, then
// { id, call, args }. Messages out: { id, result } or { id, error, code }.
//
// state, when given, is a SharedArrayBuffer of three int32 this worker keeps
// current after every call and every flush: the change counter (what
// nativeFs.ts's genBuffer holds, so it can be that buffer), whether writes
// wait for a flush, and how many open files were loaded again.

import { CAP, HEADER, STATE, STATUS, TOTAL, CHUNK, HAS_BYTES, NUMS, SEQ } from './store-layout.mjs';

const FLUSH_DELAY = 40;
const decoder = new TextDecoder();
const encoder = new TextEncoder();

// The conformance test's trap: a navigator.storage.persist () that never
// answers, as Firefox's does until the user answers its prompt, and counts
// the calls. Nothing here asks for persistence or any storage permission;
// the trap proves it.
let persistCalls = 0;
const setPersistTrap = () => {
	if (!self.navigator || !navigator.storage) return;
	Object.defineProperty(navigator.storage, 'persist', {
		configurable: true,
		value: () => {
			persistCalls++;
			return new Promise(() => {});
		},
	});
};

let port = null;
let i32 = null;
let f64 = null;
let area = null;
let M = null;
let flushTimer = 0;
let seq = 0;
// conformance run L only: a pause between posting a store call and waiting
// for its answer, as a preempted thread on a loaded host has
let lateNotify = false;
const pause = new Int32Array(new SharedArrayBuffer(4));
let state = null;
const publish = () => {
	if (!state || !M) return;
	Atomics.store(state, 0, M._vibe_kfs_gen() | 0);
	Atomics.store(state, 1, M._vibe_fs_dirty() ? 1 : 0);
	Atomics.store(state, 2, M._vibe_kfs_reloads() | 0);
};

// WASI errno numbers (src/dom/nativeFs.ts) by name, for errors of page ()
const ERRNO_NAMES = {
	2: 'EACCES',
	8: 'EBADF',
	10: 'EBUSY',
	20: 'EEXIST',
	22: 'EFBIG',
	28: 'EINVAL',
	29: 'EIO',
	31: 'EISDIR',
	32: 'ELOOP',
	37: 'ENAMETOOLONG',
	44: 'ENOENT',
	51: 'ENOSPC',
	52: 'ENOSYS',
	54: 'ENOTDIR',
	55: 'ENOTEMPTY',
	63: 'EPERM',
	69: 'EROFS',
	75: 'EXDEV',
};
class Errno extends Error {
	constructor(value, what) {
		const code = ERRNO_NAMES[-value] ?? 'E' + -value;
		super(code + ': ' + what);
		this.code = code;
		this.errno = -value;
	}
}
const must = (value, what) => {
	if (value < 0) throw new Errno(value, what);
	return value;
};

// Sends one message to opfs-worker.mjs and blocks until its answer is in.
// Being woken is not an answer: opfs-worker.mjs stores STATE 1 and only
// then notifies, so this worker can see an answer, return, start the next
// call and be woken by that late notify while STATE is still 0. A single
// Atomics.wait then took the previous call's answer (a read got a lock's
// empty reply, LOOKUP of ~/Desktop failed with EIO and every later lock had
// EINVAL), which happened under load on the full desktop. So it waits until
// STATE is 1, and the answer must carry this message's number.
const ask = (message) => {
	const mine = ++seq;
	Atomics.store(i32, STATE, 0);
	port.postMessage({ ...message, seq: mine });
	if (lateNotify) Atomics.wait(pause, 0, 0, 1);
	while (Atomics.load(i32, STATE) === 0) Atomics.wait(i32, STATE, 0);
	const got = Atomics.load(i32, SEQ);
	if (got !== mine) throw new Error('kfs: the store answered message ' + got + ' while message ' + mine + ' waited');
};

// one store call, answered before it returns
const call = (op, args) => {
	ask({ op, args });
	const status = i32[STATUS];
	let out = null;
	if (i32[HAS_BYTES]) {
		const total = i32[TOTAL];
		out = new Uint8Array(total);
		let got = 0;
		for (;;) {
			const n = i32[CHUNK];
			out.set(area.subarray(0, n), got);
			got += n;
			if (got >= total) break;
			ask({ op: 'fetch', offset: got });
		}
	}
	return { status, out, nums: [f64[NUMS], f64[NUMS + 1], f64[NUMS + 2]] };
};

globalThis.__vibeStore = {
	taken: null,
	open: (root, lock) => call('open', [root, lock]).status,
	close: () => {
		call('close', []);
	},
	kind: (path) => {
		const r = call('kind', [path]);
		return r.status < 0 ? r.status : r.nums;
	},
	read: (path) => {
		const r = call('read', [path]);
		return r.status < 0 ? r.status : r.out;
	},
	write: (path, data) => call('write', [path, data]).status,
	mkdir: (path) => call('mkdir', [path]).status,
	remove: (path, recursive) => call('remove', [path, recursive]).status,
	list: (path) => {
		const r = call('list', [path]);
		if (r.status < 0) return r.status;
		const text = decoder.decode(r.out);
		return text ? text.slice(0, -1).split('\0') : [];
	},
	move: (from, to, isDir, replace) => call('move', [from, to, isDir, replace]).status,
	lock: (exclusive) => call('lock', [exclusive]).status,
	unlock: () => {
		call('unlock', []);
	},
	token: () => decoder.decode(call('token', []).out),
};

// ---- the C side

const cstr = (text) => {
	const bytes = encoder.encode(text + '\0');
	const p = M._malloc(bytes.length);
	M.HEAPU8.set(bytes, p);
	return p;
};
const withStr = (texts, fn) => {
	const ps = texts.map(cstr);
	try {
		return fn(...ps);
	} finally {
		for (const p of ps) M._free(p);
	}
};
const withBytes = (data, fn) => {
	const p = M._malloc(data.length || 1);
	M.HEAPU8.set(data, p);
	try {
		return fn(p);
	} finally {
		M._free(p);
	}
};

// VibeAttr in wasm32 (offsets checked by a static assert in src/kfs.c)
const ATTR_SIZE = 4160;
const readAttr = (p) => {
	const u32 = M.HEAPU32;
	const attr = {
		ino: u32[p >> 2],
		mode: u32[(p >> 2) + 1],
		nlink: u32[(p >> 2) + 2],
		uid: u32[(p >> 2) + 3],
		gid: u32[(p >> 2) + 4],
		size: u32[(p + 24) >> 2] + u32[(p + 28) >> 2] * 4294967296,
		atime: M.HEAPF64[(p + 32) >> 3],
		mtime: M.HEAPF64[(p + 40) >> 3],
		ctime: M.HEAPF64[(p + 48) >> 3],
		g: u32[(p + 56) >> 2],
	};
	if (M.HEAP32[(p + 60) >> 2]) attr.target = M.UTF8ToString(p + 64);
	return attr;
};
const withAttr = (fn) => {
	const p = M._malloc(ATTR_SIZE);
	try {
		const value = fn(p);
		return value < 0 ? { value } : { value, attr: readAttr(p) };
	} finally {
		M._free(p);
	}
};

const request = (pid, op, a, b, payload) => {
	const out = M._malloc(8);
	try {
		const value = payload
			? withBytes(payload, (p) => M._vibe_kfs_request(pid, op, a, b, p, payload.length, out, out + 4))
			: M._vibe_kfs_request(pid, op, a, b, 0, 0, out, out + 4);
		const rp = M.HEAPU32[out >> 2];
		const rn = M.HEAP32[(out + 4) >> 2];
		const reply = { value };
		if (rp) {
			reply.bytes = M.HEAPU8.slice(rp, rp + rn);
			M._vibe_free(rp);
		}
		return reply;
	} finally {
		M._free(out);
	}
};

// the path API, by name
const path = {
	open: (p, flags, mode) => ({ value: withStr([p], (s) => M._vibe_fs_open(s, flags, mode)) }),
	close: (fd) => ({ value: M._vibe_fs_close(fd) }),
	read: (fd, n) => readInto(n, (buf) => M._vibe_fs_read(fd, buf, n)),
	pread: (fd, n, offset) => readInto(n, (buf) => M._vibe_fs_pread(fd, buf, n, BigInt(offset))),
	write: (fd, data) => ({ value: withBytes(data, (p) => M._vibe_fs_write(fd, p, data.length)) }),
	pwrite: (fd, data, offset) => ({
		value: withBytes(data, (p) => M._vibe_fs_pwrite(fd, p, data.length, BigInt(offset))),
	}),
	lseek: (fd, offset, whence) => ({ value: Number(M._vibe_fs_lseek(fd, BigInt(offset), whence)) }),
	truncate: (p, length) => ({ value: withStr([p], (s) => M._vibe_fs_truncate(s, BigInt(length))) }),
	ftruncate: (fd, length) => ({ value: M._vibe_fs_ftruncate(fd, BigInt(length)) }),
	stat: (p) => withStr([p], (s) => withAttr((a) => M._vibe_fs_stat(s, a))),
	lstat: (p) => withStr([p], (s) => withAttr((a) => M._vibe_fs_lstat(s, a))),
	fstat: (fd) => withAttr((a) => M._vibe_fs_fstat(fd, a)),
	mkdir: (p, mode) => ({ value: withStr([p], (s) => M._vibe_fs_mkdir(s, mode)) }),
	rmdir: (p) => ({ value: withStr([p], (s) => M._vibe_fs_rmdir(s)) }),
	unlink: (p) => ({ value: withStr([p], (s) => M._vibe_fs_unlink(s)) }),
	rename: (from, to, noReplace=false) => ({ value: withStr([from, to], (a, b) => noReplace?M._vibe_fs_rename_noreplace(a,b):M._vibe_fs_rename(a, b)) }),
	symlink: (target, p) => ({ value: withStr([target, p], (a, b) => M._vibe_fs_symlink(a, b)) }),
	chmod: (p, mode) => ({ value: withStr([p], (s) => M._vibe_fs_chmod(s, mode)) }),
	readlink: (p) =>
		withStr([p], (s) => {
			const buf = M._malloc(4096);
			try {
				const value = M._vibe_fs_readlink(s, buf, 4096);
				return value < 0 ? { value } : { value, target: M.UTF8ToString(buf) };
			} finally {
				M._free(buf);
			}
		}),
	readdir: (p) =>
		withStr([p], (s) => {
			const used = M._malloc(4);
			let cap = 4096;
			try {
				for (;;) {
					const buf = M._malloc(cap);
					try {
						const value = M._vibe_fs_readdir(s, buf, cap, used);
						const need = M.HEAP32[used >> 2];
						if (value < 0) return { value };
						if (need > cap) {
							cap = need;
							continue;
						}
						const text = decoder.decode(M.HEAPU8.slice(buf, buf + need));
						return { value, names: text ? text.slice(0, -1).split('\0') : [] };
					} finally {
						M._free(buf);
					}
				}
			} finally {
				M._free(used);
			}
		}),
};
const readInto = (n, fn) => {
	const buf = M._malloc(Math.max(1, n));
	try {
		const value = fn(buf);
		return value < 0 ? { value } : { value, bytes: M.HEAPU8.slice(buf, buf + value) };
	} finally {
		M._free(buf);
	}
};

// the session page's own access (nativeFs.ts's page ()), on the path API
const O_RDONLY = 0;
const O_WRONLY = 1;
const O_CREAT = 0o100;
const O_EXCL = 0o200;
const O_TRUNC = 0o1000;
const O_APPEND = 0o2000;
const S_IFMT = 0o170000;
const S_IFDIR = 0o040000;
const S_IFLNK = 0o120000;
const parentOf = (p) => p.slice(0, p.lastIndexOf('/')) || '/';
const readAll = (p, noFollow=false) => {
	const fd = must(path.open(p, O_RDONLY | (noFollow?0o400000:0), 0).value, 'read ' + p);
	try {
		const parts = [];
		let total = 0;
		for (;;) {
			const r = path.read(fd, 1 << 20);
			must(r.value, 'read ' + p);
			if (r.value === 0) break;
			parts.push(r.bytes);
			total += r.value;
		}
		const out = new Uint8Array(total);
		let at = 0;
		for (const part of parts) {
			out.set(part, at);
			at += part.length;
		}
		return out;
	} finally {
		path.close(fd);
	}
};
const writeAll = (p, bytes, flags, mode = 0o666) => {
	const fd = must(path.open(p, flags, mode).value, 'write ' + p);
	try {
		let at = 0;
		while (at < bytes.length) {
			const n = must(path.write(fd, bytes.subarray(at)).value, 'write ' + p);
			if (!n) throw new Errno(-29, 'write ' + p);
			at += n;
		}
	} finally {
		path.close(fd);
	}
	return bytes.length;
};
const mkdirs = (p) => {
	if (p === '/' || path.stat(p).value === 0) return;
	mkdirs(parentOf(p));
	const r = path.mkdir(p, 0o777).value;
	if (r < 0 && ERRNO_NAMES[-r] !== 'EEXIST') must(r, 'mkdir ' + p);
};
const page = (op, p, data) => {
	switch (op) {
		case 'read':
			return readAll(p);
		case 'text':
			return decoder.decode(readAll(p));
		case 'create':
		case 'copy': {
			const options = data ?? {};
			if (op === 'create' && options.exclusive !== true || op === 'copy' && options.overwrite !== false) throw new Errno(-28, op);
			const dest = op === 'copy' ? options.destination : p;
			if (typeof dest !== 'string' || !dest.startsWith('/') || dest.includes('\0')) throw new Errno(-28, op);
			const source = op === 'copy' ? (options.noFollowSource?path.lstat(p):path.stat(p)) : null;
			if (source) must(source.value, 'stat ' + p);
			if (source && (source.attr.mode & S_IFMT) === S_IFDIR) throw new Errno(-31, p);
			if(source&&(source.attr.mode&S_IFMT)===S_IFLNK)throw new Errno(-32,p);
			if(source&&(source.attr.mode&S_IFMT)!==0o100000)throw new Errno(-28,p);
			const bytes = source ? readAll(p,options.noFollowSource===true) : options.bytes ?? new Uint8Array();
			const mode = options.mode ?? (source ? source.attr.mode & 0o777 : 0o644);
			if (!(bytes instanceof Uint8Array) || !Number.isInteger(mode) || mode < 0 || mode > 0o7777) throw new Errno(-28, op);
			// Reserve with writable owner permissions, then preserve the requested
			// mode exactly rather than applying the process umask to a copy.
			writeAll(dest, bytes, O_WRONLY | O_CREAT | O_EXCL, 0o600);
			must(path.chmod(dest, mode).value, 'chmod ' + dest);
			return 0;
		}
		case 'write':
		case 'append': {
			const bytes = typeof data === 'string' ? encoder.encode(data) : new Uint8Array(data ?? []);
			mkdirs(parentOf(p));
			writeAll(p, bytes, O_WRONLY | O_CREAT | (op === 'append' ? O_APPEND : O_TRUNC));
			return bytes.length;
		}
		case 'list': {
			const r = path.readdir(p);
			must(r.value, 'list ' + p);
			return r.names.filter((name) => name !== '.' && name !== '..').sort();
		}
		case 'lstat':
		case 'stat': {
			const r=withStr([p],s=>withAttr(a=>M._vibe_fs_stat_mount(s,op==='stat'&&data?.follow===true?1:0,a)));
			must(r.value, 'stat ' + p);
			const type = r.attr.mode & S_IFMT;
			const mount=r.value;
			return { ...r.attr, inode:r.attr.ino, filesystemId:mount===1?'opfs':mount===2?'tmpfs':'rootfs', g: undefined, type: type === S_IFDIR ? 'dir' : type === S_IFLNK ? 'link' : 'file' };
		}
		case 'exists':
			return path.stat(p).value === 0 || path.lstat(p).value === 0;
		case 'mkdir':
			if(data?.exclusive===true){must(path.mkdir(p,data.mode??0o755).value,'mkdir '+p);return 0;}
			mkdirs(p);
			return path.stat(p).attr.ino;
		case 'unlink':
		case 'rmdir': {
			const r = path.lstat(p);
			must(r.value, op + ' ' + p);
			must((r.attr.mode & S_IFMT) === S_IFDIR ? path.rmdir(p).value : path.unlink(p).value, op + ' ' + p);
			return 0;
		}
		case 'symlink':
			if(data?.exclusive!==true||typeof data.target!=='string'||!data.target||data.target.includes('\0'))throw Object.assign(Error('invalid symlink target'),{errno:28,code:'EINVAL'});
			must(path.symlink(String(data.target),p).value,'symlink '+p);return 0;
		case 'rename':
			must(path.rename(p, typeof data==='string'?data:String(data.destination),typeof data==='object'&&data.overwrite===false).value, 'rename ' + p);
			return 0;
		default:
			throw new Error('unknown fs operation ' + op);
	}
};

const calls = {
	mount: (root, lock) => withStr([root, lock], (a, b) => M._vibe_fs_mount(a, b)),
	unmount: () => M._vibe_fs_unmount(),
	flush: () => M._vibe_fs_flush(),
	dirty: () => M._vibe_fs_dirty(),
	binAdd: (name) => withStr([name], (s) => M._vibe_fs_bin_add(s)),
	mounts: () => [
		['/home/user', M._vibe_kfs_home_ino()],
		['/tmp', M._vibe_kfs_tmp_ino()],
	],
	request,
	hold: (h, pid) => M._vibe_kfs_hold(h, pid) !== 0,
	releaseAll: (pid) => M._vibe_kfs_release_all(pid),
	path: (name, ...args) => path[name](...args),
	page,
	flushPath: (p) => withStr([p], (s) => M._vibe_kfs_flush_path(s)),
	outside: (type, p, previous) => withStr([p, previous ?? ''], (a, b) => M._vibe_kfs_outside(type, a, b)),
	// calls of the persistence trap, in this worker and in opfs-worker.mjs
	persistCalls: () => ({ kfs: persistCalls, opfs: call('persistCalls', []).status }),
};

// nativeFs.ts writes behind by 40 ms; so does this worker
const scheduleFlush = () => {
	if (flushTimer || !M._vibe_fs_dirty()) return;
	flushTimer = setTimeout(() => {
		flushTimer = 0;
		M._vibe_fs_flush();
		publish();
		scheduleFlush();
	}, FLUSH_DELAY);
};

self.onmessage = async ({ data }) => {
	if (data.init) {
		try {
			if (data.init.persistTrap) setPersistTrap();
			lateNotify = !!data.init.lateNotify;
			port = data.init.port;
			if (data.init.state) state = new Int32Array(data.init.state);
			const sab = new SharedArrayBuffer(HEADER + CAP);
			i32 = new Int32Array(sab, 0, HEADER / 4);
			f64 = new Float64Array(sab, 0, HEADER / 8);
			area = new Uint8Array(sab, HEADER, CAP);
			port.postMessage({ sab });
			const factory = (await import(data.init.module)).default;
			const wasm = data.init.wasm;
			M = await factory(wasm ? { locateFile: (name) => (name.endsWith('.wasm') ? wasm : name) } : {});
			publish();
			self.postMessage({ ready: true });
		} catch (error) {
			self.postMessage({ ready: false, error: String(error && error.stack ? error.stack : error) });
		}
		return;
	}
	const { id, call: name, args } = data;
	try {
		const result = calls[name](...(args || []));
		publish();
		scheduleFlush();
		self.postMessage({ id, result });
	} catch (error) {
		publish();
		// an errno travels as its message ('ENOENT: read /x'), as the layout's do
		const text = error?.code ? error.message : String(error && error.stack ? error.stack : error);
		self.postMessage({ id, error: text, code: error?.code, errno: error?.errno });
	}
};
