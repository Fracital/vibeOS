// vibeOS process kernel: the shared file system (the page side of the
// $VKFILES mount in wasm/xfce/session-wasm/proc/vibeos-kfd.js, used by
// proc-kernel.mjs). See docs/VIBEOS_SESSION.md, "Files".
//
// One tree of inodes in the page holds the home directory (/home/xfce) and
// /tmp for every process. Each process mounts both and sends every
// operation here (VIBEOS_K_FS requests); the page answers them one at a
// time, in the order they arrive, so every operation is atomic and every
// process sees every completed change (linearizable). Processes keep no
// file data. They cache looked-up names and attributes, stamped with the
// change counter below, a word in a SharedArrayBuffer that every process
// can read: any change by anyone increments it, and a process uses a cached
// entry only while the counter is the value it was stamped with.
//
// An open file is a handle (an open file description): its inode, its
// flags and its offset. Handles are held per process; a descriptor passed
// to another program (spawn, execve ()) passes the handle, so both share
// the offset, as after fork () and exec (). An unlinked file lives on while
// a handle holds it.
//
// The home directory persists in IndexedDB: changed inodes are written
// shortly after a change (write-behind, see flushDelay) and on flush ().
// /tmp is memory only and starts empty with each page, like a tmpfs.
// Only one page of an origin owns the store at a time (Web Locks); another
// page loads it and then keeps its changes in memory only.
//
// Numbers are those of the processes' libc (Emscripten's musl): WASI errno
// values, Linux mode bits and open flags.

const ENOENT = 44, EEXIST = 20, ENOTDIR = 54, EISDIR = 31, ENOTEMPTY = 55, EINVAL = 28, EBADF = 8,
	EIO = 29, EOPNOTSUPP = 58, EXDEV = 75, ENAMETOOLONG = 37, EFBIG = 22, ENOSPC = 51, EPERM = 63, ELOOP = 32, EROFS = 69;
const S_IFMT = 0o170000, S_IFDIR = 0o040000, S_IFREG = 0o100000, S_IFLNK = 0o120000;
const O_ACCMODE = 3, O_RDONLY = 0, O_WRONLY = 1, O_APPEND = 0o2000;
const nameMax = 255;
const fileMax = 512 * 1024 * 1024;

// operation numbers, shared with vibeos-kfd.js (VKFILES.OP)
export const OP = {
	LOOKUP: 1, GETATTR: 2, SETATTR: 3, MKNOD: 4, SYMLINK: 5, READLINK: 6, UNLINK: 7, RMDIR: 8,
	RENAME: 9, READDIR: 10, OPEN: 11, CLOSE: 12, READ: 13, WRITE: 14, SEEK: 15, HSTAT: 16,
	HSETATTR: 17, ADOPT: 18,
	// answered by kernel-proc.mjs for every tree (the browser's storage)
	STATFS: 19, IOCTL: 20, FSYNC: 21, FALLOCATE: 22
};

class FsError extends Error {
	constructor(errno) {
		super(`errno ${errno}`);
		this.errno = errno;
		this.code = ({44:"ENOENT",20:"EEXIST",54:"ENOTDIR",31:"EISDIR",55:"ENOTEMPTY",28:"EINVAL",8:"EBADF",29:"EIO",58:"EOPNOTSUPP",75:"EXDEV",37:"ENAMETOOLONG",22:"EFBIG",51:"ENOSPC",63:"EPERM",32:"ELOOP",69:"EROFS"})[errno];
	}
}

const fail = (errno)=>{
	throw new FsError(errno);
};

const isDir = (mode)=>(mode & S_IFMT) === S_IFDIR;
const isLink = (mode)=>(mode & S_IFMT) === S_IFLNK;
const isFile = (mode)=>(mode & S_IFMT) === S_IFREG;

export class KernelFs {
	// home: the persistent directory, tmp: the memory one; db: the
	// IndexedDB database (null: no persistence); user: [uid, gid]
	constructor({ log = ()=>{}, db = null, home = '/home/xfce', tmp = '/tmp', user = [1000, 1000], quota = 1024 * 1024 * 1024 } = {}) {
		this.log = log;
		this.dbName = db;
		this.homePath = home;
		this.tmpPath = tmp;
		this.user = user;
		this.quota = quota;
		this.used = 0;
		// genBuffer: the counter processes compare every cached lookup and
		// attribute to; slotBuffer: one counter per inode (by number modulo
		// its length), so a change drops only the caches of that inode and,
		// for its directory's slot, of that directory's entries. Inode
		// numbers outlive a rename here, so every change moves slots only
		this.genBuffer = new SharedArrayBuffer(4);
		this.gen = new Int32Array(this.genBuffer);
		this.slotBuffer = new SharedArrayBuffer(4 * 4096);
		this.slots = new Int32Array(this.slotBuffer);
		this.inodes = new Map();
		this.handles = new Map();
		this.nextIno = 16;
		this.nextHandle = 1;
		this.dirty = new Set();
		this.removed = new Set();
		this.flushTimer = 0;
		this.flushDelay = 150;
		this.flushing = null;
		this.db = null;
		this.owner = false;
		this.persistent = false;
		this.stats = { requests: 0, flushes: 0, written: 0 };
		this.root = this.make(1, '', S_IFDIR | 0o755, 0, 0, false);
		this.inodes.delete(this.root.ino);
		this.root.ino = 1;
		this.inodes.set(1, this.root);
		this.home = null;
		this.tmp = null;
	}

	// ---- inodes ----

	now() {
		return Date.now();
	}

	make(parent, name, mode, uid, gid, persist) {
		const t = this.now();
		const node = {
			ino: this.nextIno++, parent, name, mode, uid, gid, nlink: isDir(mode) ? 2 : 1,
			atime: t, mtime: t, ctime: t, persist,
			size: 0, data: isFile(mode) ? new Uint8Array(0) : null,
			entries: isDir(mode) ? new Map() : null, target: null, open: 0
		};
		this.inodes.set(node.ino, node);
		return node;
	}

	changed(node) {
		if(node)Atomics.add(this.slots, node.ino & (this.slots.length - 1), 1);
		else Atomics.add(this.gen, 0, 1);
		if(node && node.persist)this.markDirty(node);
	}

	slot(node) {
		return Atomics.load(this.slots, node.ino & (this.slots.length - 1));
	}

	markDirty(node) {
		this.dirty.add(node.ino);
		this.removed.delete(node.ino);
		this.scheduleFlush();
	}

	attr(node) {
		return {
			ino: node.ino, mode: node.mode, nlink: node.nlink, uid: node.uid, gid: node.gid,
			size: isDir(node.mode) ? 4096 : isLink(node.mode) ? node.target.length : node.size,
			atime: node.atime, mtime: node.mtime, ctime: node.ctime, target: node.target ?? undefined,
			g: Atomics.load(this.gen, 0), gn: this.slot(node)
		};
	}

	get(ino) {
		const node = this.inodes.get(ino);
		if(node == null)fail(ENOENT);
		return node;
	}

	dir(ino) {
		const node = this.get(ino);
		if(!isDir(node.mode))fail(ENOTDIR);
		return node;
	}

	checkName(name) {
		if(typeof name !== 'string' || name === '' || name === '.' || name === '..' || name.includes('/') || name.includes('\0'))fail(EINVAL);
		if(new TextEncoder().encode(name).length > nameMax)fail(ENAMETOOLONG);
	}

	// the inode's path in the tree, or null when it is unlinked
	pathOf(node) {
		const parts = [];
		let cur = node;
		for(let i = 0; i < 4096; i++) {
			if(cur.ino === 1)return `/${parts.reverse().join('/')}`;
			if(!cur.parent || cur.nlink === 0)return null;
			parts.push(cur.name);
			cur = this.inodes.get(cur.parent);
			if(cur == null)return null;
		}
		return null;
	}

	// the inode of the mount (home or /tmp) that holds NODE
	mountOf(node) {
		let cur = node;
		for(let i = 0; i < 4096 && cur; i++) {
			if(cur === this.home || cur === this.tmp)return cur.ino;
			cur = cur.parent ? this.inodes.get(cur.parent) : null;
		}
		return node.persist ? this.home.ino : this.tmp.ino;
	}

	resize(node, size) {
		if(size > fileMax)fail(EFBIG);
		const grow = size - node.size;
		if(grow > 0 && this.used + grow > this.quota)fail(ENOSPC);
		if(size > node.data.length) {
			const cap = Math.min(fileMax, Math.max(size, node.data.length * 2, 4096));
			const data = new Uint8Array(cap);
			data.set(node.data.subarray(0, node.size));
			node.data = data;
		} else if(size < node.size) {
			node.data.fill(0, size, node.size);
		}
		this.used += grow;
		node.size = size;
	}

	// the last link or handle is gone
	release(node) {
		if(node.nlink > 0 || node.open > 0)return;
		if(node.data)this.used -= node.size;
		this.inodes.delete(node.ino);
		if(node.persist) {
			this.dirty.delete(node.ino);
			this.removed.add(node.ino);
			this.scheduleFlush();
		}
	}

	link(dir, name, node) {
		dir.entries.set(name, node.ino);
		node.parent = dir.ino;
		node.name = name;
		if(isDir(node.mode))dir.nlink++;
		dir.mtime = dir.ctime = this.now();
		this.changed(dir);
	}

	unlinkEntry(dir, name, node) {
		dir.entries.delete(name);
		if(isDir(node.mode)) {
			dir.nlink--;
			node.nlink = 0;
		} else {
			node.nlink--;
		}
		node.parent = 0;
		node.ctime = dir.mtime = dir.ctime = this.now();
		this.changed(dir);
		this.changed(node);
		this.release(node);
	}

	// ---- path helpers for the page ----

	// the inode at PATH (following symlinks except, with NOFOLLOW, the last)
	resolve(path, nofollow = false) {
		let parts = path.split('/').filter(Boolean);
		let cur = this.root;
		for(let links = 0, i = 0; i < parts.length; i++) {
			const name = parts[i];
			if(name === '.')continue;
			if(!isDir(cur.mode))fail(ENOTDIR);
			if(name === '..') {
				cur = this.inodes.get(cur.parent) || this.root;
				continue;
			}
			const ino = cur.entries.get(name);
			if(ino == null)fail(ENOENT);
			const next = this.get(ino);
			if(isLink(next.mode) && (i < parts.length - 1 || !nofollow)) {
				if(++links > 40)fail(ELOOP);
				const rest = parts.slice(i + 1);
				parts = [...(next.target.startsWith('/') ? [] : (this.pathOf(cur) || '/').split('/').filter(Boolean)),
					...next.target.split('/').filter(Boolean), ...rest];
				cur = this.root;
				i = -1;
				continue;
			}
			cur = next;
		}
		return cur;
	}

	// [parent inode, last name] of PATH
	resolveParent(path) {
		const parts = path.split('/').filter(Boolean);
		const name = parts.pop();
		if(name == null)fail(EINVAL);
		return [this.resolve(`/${parts.join('/')}`), name];
	}

	mkdirs(path, uid = this.user[0], gid = this.user[1]) {
		let cur = this.root;
		path.split('/').filter(Boolean).forEach((name)=>{
			const ino = cur.entries.get(name);
			if(ino != null) {
				cur = this.get(ino);
				if(!isDir(cur.mode))fail(ENOTDIR);
				return;
			}
			const node = this.make(cur.ino, name, S_IFDIR | 0o755, uid, gid, cur.persist || cur === this.home);
			this.link(cur, name, node);
			cur = node;
		});
		return cur;
	}

	// ---- start ----

	// creates the tree and loads the home directory; SKEL ({ dirs: [path],
	// files: { path: bytes } }, paths relative to the home directory) fills
	// a home directory that has never been stored
	async start({ skel = null } = {}) {
		const homeParts = this.homePath.split('/').filter(Boolean);
		const homeName = homeParts.pop();
		const homeParent = this.mkdirs(`/${homeParts.join('/')}`, 0, 0);
		let loaded = false;
		if(this.dbName && typeof indexedDB !== 'undefined') {
			try {
				await this.claim();
				this.db = await this.openDb();
				loaded = await this.load(homeParent, homeName);
				this.persistent = this.owner;
			} catch (err) {
				this.log(`kernel-fs: FAIL IndexedDB ${this.dbName}: ${err && err.message ? err.message : err}; the home directory stays in memory`);
				this.db = null;
			}
		}
		if(!loaded) {
			this.home = this.make(homeParent.ino, homeName, S_IFDIR | 0o755, this.user[0], this.user[1], true);
			this.link(homeParent, homeName, this.home);
			if(skel)this.fillSkel(skel);
			this.markDirty(this.home);
		}
		const tmpParts = this.tmpPath.split('/').filter(Boolean);
		const tmpName = tmpParts.pop();
		const tmpParent = this.mkdirs(`/${tmpParts.join('/')}`, 0, 0);
		this.tmp = this.make(tmpParent.ino, tmpName, S_IFDIR | 0o1777, 0, 0, false);
		this.link(tmpParent, tmpName, this.tmp);
		if(this.persistent)await this.flush();
		this.log(`kernel-fs: ${this.homePath} ${loaded ? 'loaded from' : 'created in'} ${this.db ? `IndexedDB ${this.dbName}` : 'memory'} (${this.inodes.size} inodes, ${this.used} bytes)${this.db && !this.owner ? '; another page owns the store, changes stay in memory' : ''}`);
	}

	fillSkel(skel) {
		(skel.dirs || []).forEach((dir)=>this.mkdirs(`${this.homePath}/${dir}`));
		Object.entries(skel.files || {}).forEach(([rel, bytes])=>{
			const [dir, name] = this.resolveParent(`${this.homePath}/${rel}`);
			const node = this.make(dir.ino, name, S_IFREG | 0o644, this.user[0], this.user[1], true);
			this.resize(node, bytes.length);
			node.data.set(bytes);
			this.link(dir, name, node);
			this.markDirty(node);
		});
	}

	claim() {
		if(typeof navigator === 'undefined' || !navigator.locks) {
			this.owner = true;
			return Promise.resolve();
		}
		return new Promise((resolve)=>{
			navigator.locks.request(`${this.dbName}#owner`, { ifAvailable: true }, (lock)=>{
				this.owner = lock != null;
				resolve();
				// held for the life of the page
				return lock ? new Promise(()=>{}) : null;
			});
		});
	}

	openDb() {
		return new Promise((resolve, reject)=>{
			const req = indexedDB.open(this.dbName, 1);
			req.onupgradeneeded = ()=>{
				const db = req.result;
				if(!db.objectStoreNames.contains('inodes'))db.createObjectStore('inodes', { keyPath: 'ino' });
				if(!db.objectStoreNames.contains('meta'))db.createObjectStore('meta');
			};
			req.onsuccess = ()=>resolve(req.result);
			req.onerror = ()=>reject(req.error);
		});
	}

	async load(homeParent, homeName) {
		const tx = this.db.transaction(['inodes', 'meta'], 'readonly');
		const all = await new Promise((resolve, reject)=>{
			const req = tx.objectStore('inodes').getAll();
			req.onsuccess = ()=>resolve(req.result);
			req.onerror = ()=>reject(req.error);
		});
		const meta = await new Promise((resolve, reject)=>{
			const req = tx.objectStore('meta').get('super');
			req.onsuccess = ()=>resolve(req.result);
			req.onerror = ()=>reject(req.error);
		});
		if(!meta || !all.length)return false;
		const records = new Map(all.map((r)=>[r.ino, r]));
		const top = records.get(meta.home);
		if(!top || !isDir(top.mode))return false;
		this.nextIno = Math.max(this.nextIno, meta.nextIno || 0, ...all.map((r)=>r.ino + 1));
		// rebuild from the home directory down; records nothing reaches
		// (left by a crash between two writes) are dropped
		const build = (rec, parent, name)=>{
			const node = {
				ino: rec.ino, parent, name, mode: rec.mode, uid: rec.uid, gid: rec.gid, nlink: rec.nlink,
				atime: rec.atime, mtime: rec.mtime, ctime: rec.ctime, persist: true, size: 0, data: null,
				entries: null, target: null, open: 0
			};
			this.inodes.set(node.ino, node);
			if(isFile(rec.mode)) {
				node.data = rec.data ? new Uint8Array(rec.data) : new Uint8Array(0);
				node.size = node.data.length;
				this.used += node.size;
			} else if(isLink(rec.mode)) {
				node.target = rec.target || '';
			} else if(isDir(rec.mode)) {
				node.entries = new Map();
				node.nlink = 2;
				(rec.entries || []).forEach(([childName, ino])=>{
					const child = records.get(ino);
					if(!child || this.inodes.has(ino))return;
					node.entries.set(childName, ino);
					const built = build(child, node.ino, childName);
					if(isDir(built.mode))node.nlink++;
				});
			}
			if(!isDir(node.mode))node.nlink = 1;
			return node;
		};
		this.home = build(top, homeParent.ino, homeName);
		homeParent.entries.set(homeName, this.home.ino);
		homeParent.nlink++;
		[...records.keys()].forEach((ino)=>{
			if(!this.inodes.has(ino))this.removed.add(ino);
		});
		return true;
	}

	scheduleFlush() {
		if(!this.persistent || this.flushTimer)return;
		this.flushTimer = setTimeout(()=>{
			this.flushTimer = 0;
			this.flush().catch((err)=>this.log(`kernel-fs: FAIL flush: ${err && err.message ? err.message : err}`));
		}, this.flushDelay);
	}

	// writes every changed inode of the home directory; resolves when the
	// IndexedDB transaction has committed
	async flush() {
		if(!this.persistent)return;
		while(this.flushing)await this.flushing;
		if(this.dirty.size === 0 && this.removed.size === 0)return;
		const dirty = [...this.dirty];
		const removed = [...this.removed];
		this.dirty.clear();
		this.removed.clear();
		const run = new Promise((resolve, reject)=>{
			const tx = this.db.transaction(['inodes', 'meta'], 'readwrite');
			const store = tx.objectStore('inodes');
			dirty.forEach((ino)=>{
				const node = this.inodes.get(ino);
				if(!node || !node.persist || node.nlink === 0)return;
				const rec = {
					ino, mode: node.mode, uid: node.uid, gid: node.gid, nlink: node.nlink,
					atime: node.atime, mtime: node.mtime, ctime: node.ctime
				};
				if(node.data)rec.data = node.data.slice(0, node.size).buffer;
				if(node.entries)rec.entries = [...node.entries];
				if(node.target != null)rec.target = node.target;
				store.put(rec);
				this.stats.written++;
			});
			removed.forEach((ino)=>store.delete(ino));
			tx.objectStore('meta').put({ home: this.home.ino, nextIno: this.nextIno }, 'super');
			tx.oncomplete = ()=>resolve();
			tx.onerror = tx.onabort = ()=>{
				dirty.forEach((ino)=>this.dirty.add(ino));
				removed.forEach((ino)=>this.removed.add(ino));
				reject(tx.error);
			};
		});
		this.flushing = run.finally(()=>{
			this.flushing = null;
		});
		this.stats.flushes++;
		await this.flushing;
	}

	// ---- handles ----

	hold(h, pid) {
		const handle = this.handles.get(h);
		if(handle == null)return false;
		handle.holders.add(pid);
		return true;
	}

	closeHandle(h, pid) {
		const handle = this.handles.get(h);
		if(handle == null || !handle.holders.delete(pid))return;
		if(handle.holders.size > 0)return;
		this.handles.delete(h);
		const node = this.inodes.get(handle.ino);
		if(node) {
			node.open--;
			this.release(node);
		}
	}

	// every handle PID holds, when it exits
	releaseAll(pid) {
		[...this.handles.values()].forEach((handle)=>{
			if(handle.holders.has(pid))this.closeHandle(handle.h, pid);
		});
	}

	handleOf(h, pid) {
		const handle = this.handles.get(h);
		if(handle == null || !handle.holders.has(pid))fail(EBADF);
		const node = this.inodes.get(handle.ino);
		if(node == null)fail(EBADF);
		return [handle, node];
	}

	// ---- operations ----

	setAttrs(node, args) {
		const t = this.now();
		if(args.mode != null)node.mode = (node.mode & S_IFMT) | (args.mode & 0o7777);
		if(args.size != null) {
			if(isDir(node.mode))fail(EISDIR);
			if(!isFile(node.mode))fail(EINVAL);
			if(args.size < 0)fail(EINVAL);
			this.resize(node, args.size);
			node.mtime = t;
		}
		if(args.atime != null)node.atime = args.atime;
		if(args.mtime != null)node.mtime = args.mtime;
		node.ctime = args.ctime != null ? args.ctime : t;
		this.changed(node);
	}

	read(node, pos, len) {
		if(pos >= node.size)return new Uint8Array(0);
		return node.data.slice(pos, Math.min(node.size, pos + len));
	}

	write(node, pos, bytes) {
		const end = pos + bytes.length;
		if(end > node.size)this.resize(node, end);
		node.data.set(bytes, pos);
		node.mtime = node.ctime = this.now();
		this.changed(node);
		return bytes.length;
	}

	// a request from process PID: { value, bytes }
	request(pid, op, a, b, payload) {
		this.stats.requests++;
		let args = null;
		let data = null;
		if(payload && payload.length >= 4) {
			const n = new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0, true);
			if(n > 0)args = JSON.parse(new TextDecoder().decode(payload.subarray(4, 4 + n)));
			data = payload.subarray(4 + n);
		}
		try {
			return this.run(pid, op, a, b, args || {}, data);
		} catch (err) {
			if(err instanceof FsError)return { value: -err.errno };
			this.log(`kernel-fs: FAIL operation ${op}: ${err && err.stack ? err.stack : err}`);
			return { value: -EINVAL };
		}
	}

	run(pid, op, a, b, args, data) {
		const json = (obj)=>({ value: 0, bytes: new TextEncoder().encode(JSON.stringify(obj)) });
		const pos64 = (value, pos, more)=>{
			const out = new Uint8Array(8 + (more ? more.length : 0));
			new DataView(out.buffer).setFloat64(0, pos, true);
			if(more)out.set(more, 8);
			return { value, bytes: out };
		};
		switch(op) {
		case OP.LOOKUP: {
			const dir = this.dir(args.dir);
			if(args.name === '.')return json(this.attr(dir));
			if(args.name === '..')return json(this.attr(this.get(dir.parent)));
			const ino = dir.entries.get(args.name);
			if(ino == null)fail(ENOENT);
			return json({ ...this.attr(this.get(ino)), gd: this.slot(dir) });
		}
		case OP.GETATTR:
			return json(this.attr(this.get(args.ino)));
		case OP.SETATTR: {
			const node = this.get(args.ino);
			this.setAttrs(node, args);
			return json(this.attr(node));
		}
		case OP.MKNOD:
		case OP.SYMLINK: {
			const dir = this.dir(args.dir);
			this.checkName(args.name);
			if(dir.entries.has(args.name))fail(EEXIST);
			if(dir.nlink === 0)fail(ENOENT);
			let mode = op === OP.SYMLINK ? S_IFLNK | 0o777 : args.mode;
			if(op === OP.MKNOD && !isDir(mode) && !isFile(mode))fail(EPERM);
			mode = (mode & S_IFMT) | (mode & 0o7777);
			const node = this.make(dir.ino, args.name, mode, this.user[0], this.user[1], dir.persist);
			if(op === OP.SYMLINK)node.target = String(args.target);
			this.link(dir, args.name, node);
			this.changed(node);
			return json({ ...this.attr(node), gd: this.slot(dir) });
		}
		case OP.READLINK: {
			const node = this.get(args.ino);
			if(!isLink(node.mode))fail(EINVAL);
			return json({ target: node.target });
		}
		case OP.UNLINK: {
			const dir = this.dir(args.dir);
			const ino = dir.entries.get(args.name);
			if(ino == null)fail(ENOENT);
			const node = this.get(ino);
			if(isDir(node.mode))fail(EISDIR);
			this.unlinkEntry(dir, args.name, node);
			return json({});
		}
		case OP.RMDIR: {
			const dir = this.dir(args.dir);
			const ino = dir.entries.get(args.name);
			if(ino == null)fail(ENOENT);
			const node = this.get(ino);
			if(!isDir(node.mode))fail(ENOTDIR);
			if(node.entries.size > 0)fail(ENOTEMPTY);
			if(node === this.home || node === this.tmp)fail(EPERM);
			this.unlinkEntry(dir, args.name, node);
			return json({});
		}
		case OP.RENAME:
			this.rename(args);
			return json({});
		case OP.READDIR: {
			const dir = this.dir(args.ino);
			const entries = [...dir.entries].map(([name, ino])=>[name, this.attr(this.get(ino))]);
			return json({ entries, g: Atomics.load(this.gen, 0), gd: this.slot(dir) });
		}
		case OP.OPEN: {
			const node = this.get(args.ino);
			const flags = b;
			if(isDir(node.mode) && (flags & O_ACCMODE) !== O_RDONLY)fail(EISDIR);
			const h = this.nextHandle++;
			this.handles.set(h, { h, ino: node.ino, flags, pos: 0, holders: new Set([pid]) });
			node.open++;
			return { value: h };
		}
		case OP.CLOSE:
			this.closeHandle(a, pid);
			return { value: 0 };
		case OP.READ: {
			const [handle, node] = this.handleOf(a, pid);
			if((handle.flags & O_ACCMODE) === O_WRONLY)fail(EBADF);
			if(isDir(node.mode))fail(EISDIR);
			const implicit = args.pos == null || args.pos < 0;
			const start = implicit ? handle.pos : args.pos;
			const bytes = this.read(node, start, Math.max(0, b));
			if(implicit)handle.pos = start + bytes.length;
			return pos64(bytes.length, start, bytes);
		}
		case OP.WRITE: {
			const [handle, node] = this.handleOf(a, pid);
			if((handle.flags & O_ACCMODE) === O_RDONLY)fail(EBADF);
			const implicit = args.pos == null || args.pos < 0;
			const start = handle.flags & O_APPEND ? node.size : implicit ? handle.pos : args.pos;
			const n = this.write(node, start, data || new Uint8Array(0));
			if(implicit || handle.flags & O_APPEND)handle.pos = start + n;
			return pos64(n, start);
		}
		case OP.SEEK: {
			const [handle, node] = this.handleOf(a, pid);
			const base = args.whence === 1 ? handle.pos : args.whence === 2 ? node.size : 0;
			const pos = base + args.offset;
			if(pos < 0 || ![0, 1, 2].includes(args.whence))fail(EINVAL);
			handle.pos = pos;
			return json({ pos });
		}
		case OP.HSTAT: {
			const [, node] = this.handleOf(a, pid);
			return json(this.attr(node));
		}
		case OP.HSETATTR: {
			const [handle, node] = this.handleOf(a, pid);
			if(args.size != null && (handle.flags & O_ACCMODE) === O_RDONLY)fail(EINVAL);
			this.setAttrs(node, args);
			return json(this.attr(node));
		}
		case OP.FSYNC: {
			const [, node] = this.handleOf(a, pid);
			// /tmp is memory-only. For the persistent home, acknowledge only
			// after all writes already accepted by the kernel have committed.
			if(!node.persist || !this.persistent)return { value: 0 };
			return this.flush().then(()=>({ value: 0 }), (err)=>{
				this.log(`kernel-fs: FAIL fsync: ${err && err.message ? err.message : err}`);
				return { value: -EIO };
			});
		}
		case OP.FALLOCATE: {
			const [handle, node] = this.handleOf(a, pid);
			if(!isFile(node.mode) || args.mode !== 0)fail(EOPNOTSUPP);
			if((handle.flags & O_ACCMODE) === O_RDONLY)fail(EBADF);
			const {offset,length} = args;
			const end = offset + length;
			if(!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || !Number.isSafeInteger(end) || offset < 0 || length <= 0)fail(EINVAL);
			// Reserve the extension against the standalone kernel's real
			// quota, without moving the open description's offset or
			// overwriting already allocated bytes. resize zero-fills growth.
			if(end > node.size) {
				this.resize(node,end);
				node.mtime = node.ctime = this.now();
				this.changed(node);
			}
			return { value: 0 };
		}
		case OP.ADOPT: {
			const [handle, node] = this.handleOf(a, pid);
			return json({ attr: this.attr(node), path: this.pathOf(node), flags: handle.flags, pos: handle.pos, root: this.mountOf(node) });
		}
		default:
			fail(EINVAL);
		}
		return { value: -EINVAL };
	}

	rename({ odir, oname, ndir, nname, noReplace=false }) {
		const from = this.dir(odir);
		const to = this.dir(ndir);
		this.checkName(nname);
		const ino = from.entries.get(oname);
		if(ino == null)fail(ENOENT);
		const node = this.get(ino);
		if(this.mountOf(from) !== this.mountOf(to))fail(EXDEV);
		if(node === this.home || node === this.tmp)fail(EPERM);
		if(isDir(node.mode)) {
			// not into itself
			for(let cur = to; cur; cur = cur.ino === 1 ? null : this.inodes.get(cur.parent)) {
				if(cur === node)fail(EINVAL);
			}
		}
		const existing = to.entries.get(nname);
		if(noReplace && existing != null)fail(EEXIST);
		if(existing === ino)return;
		if(existing != null) {
			const victim = this.get(existing);
			if(isDir(node.mode)) {
				if(!isDir(victim.mode))fail(ENOTDIR);
				if(victim.entries.size > 0)fail(ENOTEMPTY);
			} else if(isDir(victim.mode)) {
				fail(EISDIR);
			}
			this.unlinkEntry(to, nname, victim);
		}
		from.entries.delete(oname);
		if(isDir(node.mode))from.nlink--;
		from.mtime = from.ctime = this.now();
		this.changed(from);
		this.link(to, nname, node);
		node.ctime = this.now();
		this.changed(node);
	}

	// ---- the page's own access (window.vibeosSession.fs, tests) ----

	// OP: 'read' (bytes), 'text', 'write' (DATA: string or bytes; creates
	// the file and missing directories), 'append', 'list', 'stat',
	// 'mkdir', 'unlink', 'rmdir', 'rename' (DATA: the new path), 'exists'
	page(op, path, data) {
		try {
			switch(op) {
			case 'read':
			case 'text': {
				const node = this.resolve(path);
				if(!isFile(node.mode))fail(EISDIR);
				const bytes = node.data.slice(0, node.size);
				return op === 'text' ? new TextDecoder().decode(bytes) : bytes;
			}
			case 'create':
			case 'copy': {
				const options=data || {};
				if(typeof path!=='string'||!path.startsWith('/')||path.includes('\0'))fail(EINVAL);
				if(op==='create' && options.exclusive!==true || op==='copy' && options.overwrite!==false)fail(EINVAL);
				const source=op==='copy'?this.resolve(path,options.noFollowSource===true):null;
				if(source&&options.noFollowSource&&isLink(source.mode))fail(ELOOP);
				if(source && !isFile(source.mode))fail(isDir(source.mode)?EISDIR:EINVAL);
				const dest=source?options.destination:path;
				if(typeof dest!=='string'||!dest.startsWith('/')||dest.includes('\0'))fail(EINVAL);
				const [dir,name]=this.resolveParent(dest);
				if(!isDir(dir.mode))fail(ENOTDIR);
				if(!this.mountOf(dir) || dir===this.root)fail(EPERM);
				this.checkName(name);
				if(dir.entries.has(name))fail(EEXIST);
				const bytes=source?this.read(source,0,source.size):options.bytes===undefined?new Uint8Array():options.bytes;
				if(!(ArrayBuffer.isView(bytes) && Object.prototype.toString.call(bytes)==='[object Uint8Array]'))fail(EINVAL);
				const mode=options.mode??(source?source.mode&0o777:0o644);
				if(!Number.isInteger(mode)||mode<0||mode>0o7777)fail(EINVAL);
				if(bytes.length>fileMax)fail(EFBIG);
				if(this.used+bytes.length>this.quota)fail(ENOSPC);
				const node=this.make(dir.ino,name,S_IFREG|mode,this.user[0],this.user[1],dir.persist);
				this.write(node,0,bytes);
				this.link(dir,name,node);
				return 0;
			}
			case 'write':
			case 'append': {
				const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data || []);
				const parts = path.split('/').filter(Boolean);
				const name = parts.pop();
				if(name == null)fail(EINVAL);
				const dir = this.mkdirs(`/${parts.join('/')}`);
				const ino = dir.entries.get(name);
				let node;
				if(ino == null) {
					this.checkName(name);
					node = this.make(dir.ino, name, S_IFREG | 0o644, this.user[0], this.user[1], dir.persist);
					this.link(dir, name, node);
				} else {
					node = this.resolve(path);
					if(!isFile(node.mode))fail(EISDIR);
				}
				if(op === 'write')this.resize(node, 0);
				this.write(node, node.size, bytes);
				return bytes.length;
			}
			case 'list': {
				const node = this.resolve(path);
				if(!isDir(node.mode))fail(ENOTDIR);
				return [...node.entries.keys()].sort();
			}
			case 'statfs': {
				const node=this.resolve(path);
				const mount=this.mountOf(node),filesystemId=mount===this.home.ino?'idb-home':'tmpfs';
				// This implementation enforces one shared in-memory quota.
				return {type:filesystemId,filesystemId,totalBytes:this.quota,freeBytes:this.quota-this.used,availableBytes:this.quota-this.used,usedBytes:this.used,maxNameLength:255,capacityScope:'shared-kernel'};
			}
			case 'lstat':
			case 'stat': {
				const node=this.resolve(path,op==='lstat'||data?.follow!==true);
				const a = this.attr(node);
				a.inode=a.ino;a.filesystemId=this.mountOf(node)===this.home.ino?'idb-home':'tmpfs';
				delete a.g;
				delete a.gn;
				a.type = isDir(a.mode) ? 'dir' : isLink(a.mode) ? 'link' : 'file';
				return a;
			}
			case 'exists':
				try {
					this.resolve(path, true);
					return true;
				} catch (err) {
					if(err instanceof FsError)return false;
					throw err;
				}
			case 'mkdir':
			case 'symlink': {
				if(op==='mkdir'&&!data?.exclusive)return this.mkdirs(path).ino;
				if(data?.exclusive!==true)fail(EINVAL);
				const [dir,name]=this.resolveParent(path);
				if(!isDir(dir.mode))fail(ENOTDIR);
				const mode=data.mode??0o755;
				if(!Number.isInteger(mode)||mode<0||mode>0o7777)fail(EINVAL);
				if(op==='symlink'&&(typeof data.target!=='string'||!data.target||data.target.includes('\0')))fail(EINVAL);
				this.run(0,op==='mkdir'?OP.MKNOD:OP.SYMLINK,0,0,{dir:dir.ino,name,mode:S_IFDIR|mode,target:data.target},null);
				return 0;
			}
			case 'unlink':
			case 'rmdir': {
				const [dir, name] = this.resolveParent(path);
				this.run(0, op === 'unlink' ? OP.UNLINK : OP.RMDIR, 0, 0, { dir: dir.ino, name }, null);
				return 0;
			}
			case 'rename': {
				const [odir, oname] = this.resolveParent(path);
				const destination=typeof data==='string'?data:data?.destination;
				if(typeof destination!=='string'||!destination.startsWith('/')||destination.includes('\0')||(typeof data!=='string'&&data?.overwrite!==false))fail(EINVAL);
				const [ndir, nname] = this.resolveParent(destination);
				this.rename({ odir: odir.ino, oname, ndir: ndir.ino, nname,noReplace:typeof data!=='string' });
				return 0;
			}
			default:
				throw new Error(`unknown fs operation ${op}`);
			}
		} catch (err) {
			if(err instanceof FsError) {
				const e = new Error(`${op} ${path}: errno ${err.errno}`);
				e.errno = err.errno;
				e.code = ({20:'EEXIST',44:'ENOENT',31:'EISDIR',54:'ENOTDIR',28:'EINVAL',51:'ENOSPC',22:'EFBIG',63:'EPERM',32:'ELOOP',37:'ENAMETOOLONG',75:'EXDEV',8:'EBADF',55:'ENOTEMPTY'})[err.errno];
				throw e;
			}
			throw err;
		}
	}

	// [mount path, inode] pairs for the processes
	mounts() {
		return [[this.homePath, this.home.ino], [this.tmpPath, this.tmp.ino]];
	}
}

// Page access to the same immutable root image and mutable mounts as native
// processes. The destination is reserved by the actual writable backend.
export function rootImagePage(rootfs, backing, home='/home/user') {
	const dirs=new Map(rootfs.index.dirs),links=new Map(rootfs.index.links);
	const entries=rootfs.byPath??new Map(rootfs.index.files.map(entry=>[entry[0],entry]));
	const ino=new Map([...new Set(['/',...dirs.keys(),...entries.keys(),...links.keys()])].map((path,i)=>[path,i+1]));
	const under=(p,b)=>p===b||p.startsWith(b+'/');
	const mutable=p=>under(p,home)||under(p,'/tmp');
	const dynamic=p=>['/proc','/sys','/dev'].some(m=>under(p,m));
	const clean=p=>{
		if(typeof p!=='string'||!p.startsWith('/')||p.includes('\0'))fail(EINVAL);
		const parts=[];
		for(const part of p.split('/')){if(part==='..')parts.pop();else if(part&&part!=='.')parts.push(part);}
		return '/'+parts.join('/');
	};
	const resolve=(p,follow=true)=>{
		for(let hops=0;hops<=40;hops++){
			const parts=p.split('/').filter(Boolean);
			let changed=false;
			for(let i=0;i<parts.length;i++){
				const name='/'+parts.slice(0,i+1).join('/');
				if(mutable(name))return p;
				const link=links.get(name);
				if(link===undefined||(!follow&&i===parts.length-1))continue;
				const base=link.startsWith('/')?link:name.slice(0,name.lastIndexOf('/'))+'/'+link;
				p=clean(base+'/'+parts.slice(i+1).join('/'));changed=true;break;
			}
			if(!changed)return p;
		}
		fail(ELOOP);
	};
	const stat=p=>{
		const file=entries.get(p),target=links.get(p),dir=p==='/'||dirs.has(p);
		if(!file&&target===undefined&&!dir)return null;
		const mode=file?.[1]??(target!==undefined?0o120777:dirs.get(p)??0o40555);
		return {ino:ino.get(p),inode:ino.get(p),filesystemId:'rootfs',mode,uid:0,gid:0,
			nlink:dir?2+[...dirs.keys()].filter(n=>n!==p&&n.slice(0,n.lastIndexOf('/'))===(p==='/'?'':p)).length:1,
			size:file?file[3]-file[2]:target!==undefined?new TextEncoder().encode(target).length:0,
			atime:null,mtime:null,ctime:null,type:dir?'dir':target!==undefined?'link':'file',target};
	};
	const bytes=p=>{
		const f=entries.get(p);
		if(!f)fail(stat(p)?.type==='dir'?EISDIR:ENOENT);
		return new Uint8Array(rootfs.buffer,f[2],f[3]-f[2]).slice();
	};
	return async(op,requested,data)=>{
		const initial=clean(requested);
		const p=resolve(initial,!(['lstat','rename','unlink','rmdir','create','mkdir','symlink'].includes(op)||op==='stat'&&data?.follow!==true||op==='copy'&&data?.noFollowSource===true));
		if(op==='copy'){
			if(data?.overwrite!==false)fail(EINVAL);
			const dest=clean(data.destination);
			if(!mutable(dest))fail(EROFS);
			if(mutable(p))return backing('copy',p,{...data,destination:dest});
			const source=stat(p);
			if(!source)return backing('copy',p,{...data,destination:dest});
			if(source.type==='link')fail(ELOOP);
			if(source.type!=='file')fail(EISDIR);
			return backing('create',dest,{exclusive:true,mode:data.mode??(source.mode&0o777),bytes:bytes(p)});
		}
		if(dynamic(p))return backing(op,p,data);
		if(mutable(p)){
			if(op==='rename'){const dest=typeof data==='string'?data:data?.destination;if(dest&&!mutable(clean(dest)))fail(EXDEV);}
			return backing(op,p,data);
		}
		const info=stat(p);
		if(!info)return backing(op,p,data);
		switch(op){
		case 'stat':case 'lstat':return info;
		case 'exists':return true;
		case 'read':return bytes(p);
		case 'text':return new TextDecoder().decode(bytes(p));
		case 'list':{
			if(info.type!=='dir')fail(ENOTDIR);
			const prefix=p==='/'?'/':p+'/';
			return [...new Set([...ino.keys()].filter(n=>n!==p&&n.startsWith(prefix)).map(n=>n.slice(prefix.length).split('/')[0]))].sort();
		}
		case 'statfs':return {type:'rootfs',filesystemId:'rootfs',totalBytes:rootfs.buffer.byteLength,usedBytes:rootfs.buffer.byteLength,freeBytes:0,availableBytes:0,capacityScope:'mount'};
		case 'rename':{
			const destination=typeof data==='string'?data:data?.destination;
			if(destination&&mutable(clean(destination)))fail(EXDEV);
			fail(EROFS);
		}
		default:fail(EROFS);
		}
	};
}
