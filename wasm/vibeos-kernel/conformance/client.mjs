// src/path.c in JS, line for line: the path API as a client of the inode
// protocol. The conformance page drives the JS server (src/dom/nativeFs.ts)
// and the C server with it, so both see the same requests, and records each
// request and reply.

const E = {
	EACCES: 2,
	EBADF: 8,
	EBUSY: 10,
	EEXIST: 20,
	EINVAL: 28,
	EIO: 29,
	EISDIR: 31,
	ELOOP: 32,
	ENOENT: 44,
	ENOTDIR: 54,
	EPERM: 63,
	EROFS: 69,
	EXDEV: 75,
};
const OP = {
	LOOKUP: 1,
	GETATTR: 2,
	SETATTR: 3,
	MKNOD: 4,
	SYMLINK: 5,
	READLINK: 6,
	UNLINK: 7,
	RMDIR: 8,
	RENAME: 9,
	READDIR: 10,
	OPEN: 11,
	CLOSE: 12,
	READ: 13,
	WRITE: 14,
	SEEK: 15,
	HSTAT: 16,
	HSETATTR: 17,
	ADOPT: 18,
};
export const O = {
	RDONLY: 0,
	WRONLY: 1,
	RDWR: 2,
	ACCMODE: 3,
	CREAT: 0o100,
	EXCL: 0o200,
	TRUNC: 0o1000,
	APPEND: 0o2000,
	DIRECTORY: 0o200000,
	NOFOLLOW: 0o400000,
};
const S_IFMT = 0o170000;
const S_IFDIR = 0o040000;
const S_IFREG = 0o100000;
const S_IFLNK = 0o120000;
const N = { ROOT: 0, HOME: 1, BIN: 2, BINFILE: 3, REAL: 4 };
const CLIENT_PID = 1;
const MAX_FDS = 1024;
const MAX_HOPS = 40;
const BIN_INO_BASE = 0x7f000000;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

// vk_norm (): '.', empty parts and '..' by text
export const norm = (path) => {
	const parts = [];
	for (const part of path.split('/')) {
		if (!part || part === '.') continue;
		if (part === '..') parts.pop();
		else parts.push(part);
	}
	return '/' + parts.join('/');
};
const parentOf = (path) => path.slice(0, path.lastIndexOf('/')) || '/';
const baseOf = (path) => path.slice(path.lastIndexOf('/') + 1);
const join = (dir, name) => (dir === '/' ? '/' + name : dir + '/' + name);

export const decodeReply = (op, reply) => {
	if (!reply.bytes) return undefined;
	if (op === OP.READ || op === OP.WRITE) {
		const view = new DataView(reply.bytes.buffer, reply.bytes.byteOffset, reply.bytes.byteLength);
		const out = { start: reply.bytes.length >= 8 ? view.getFloat64(0, true) : null };
		if (op === OP.READ) out.data = Array.from(reply.bytes.subarray(8));
		return out;
	}
	try {
		return JSON.parse(decoder.decode(reply.bytes));
	} catch {
		return { unparsed: Array.from(reply.bytes) };
	}
};

export const createClient = ({ request, homeIno, tmpIno, bins }) => {
	const trace = [];
	const fds = new Array(MAX_FDS).fill(null);

	const send = async (op, a, b, args, data) => {
		const json = args ? encoder.encode(JSON.stringify(args)) : new Uint8Array(0);
		const payload = new Uint8Array(4 + json.length + (data ? data.length : 0));
		new DataView(payload.buffer).setUint32(0, json.length, true);
		payload.set(json, 4);
		if (data) payload.set(data, 4 + json.length);
		const reply = await request(CLIENT_PID, op, a, b, payload);
		trace.push({
			op,
			a,
			b,
			args,
			data: data ? Array.from(data) : undefined,
			value: reply.value,
			reply: decodeReply(op, reply),
		});
		return reply;
	};
	const sendJson = async (op, a, b, args) => {
		const r = await send(op, a, b, args);
		if (r.value < 0) return { value: r.value };
		let json = null;
		if (r.bytes && r.bytes.length > 0) {
			try {
				json = JSON.parse(decoder.decode(r.bytes));
			} catch {
				return { value: -E.EIO };
			}
		}
		return { value: r.value, json };
	};
	const attrFrom = (j) => {
		const a = {
			ino: j.ino,
			mode: j.mode,
			nlink: j.nlink,
			uid: j.uid,
			gid: j.gid,
			size: j.size,
			atime: j.atime,
			mtime: j.mtime,
			ctime: j.ctime,
			g: j.g,
		};
		if (typeof j.target === 'string') a.target = j.target;
		return a;
	};
	const attrOp = async (op, args) => {
		const r = await sendJson(op, 0, 0, args);
		return r.value < 0 ? { value: r.value } : { value: r.value, attr: attrFrom(r.json) };
	};
	const getattr = (ino) => attrOp(OP.GETATTR, { ino });
	const lookup = (dir, name) => attrOp(OP.LOOKUP, { dir, name });

	const synth = (kind, ino, mode, path) => ({
		kind,
		path,
		attr: {
			ino,
			mode,
			nlink: (mode & S_IFMT) === S_IFDIR ? 2 : 1,
			uid: 0,
			gid: 0,
			size: (mode & S_IFMT) === S_IFDIR ? 4096 : 0,
			atime: 0,
			mtime: 0,
			ctime: 0,
			g: 0,
		},
	});
	const isDir = (n) => (n.attr.mode & S_IFMT) === S_IFDIR;
	const isLink = (n) => (n.attr.mode & S_IFMT) === S_IFLNK;

	const normPath = (path) => {
		if (typeof path !== 'string' || path[0] !== '/') return { value: -E.EINVAL };
		return { value: 0, path: norm(path) };
	};
	const binIndex = (name) => bins.indexOf(name);

	const step = async (dir, name) => {
		const path = join(dir.path, name);
		switch (dir.kind) {
			case N.ROOT:
				if (name === 'home') return { value: 0, node: synth(N.HOME, 2, S_IFDIR | 0o755, path) };
				if (name === 'bin') return { value: 0, node: synth(N.BIN, 3, S_IFDIR | 0o555, path) };
				if (name === 'tmp') {
					const r = await getattr(tmpIno);
					return r.value < 0 ? r : { value: 0, node: { kind: N.REAL, path, attr: r.attr } };
				}
				return { value: -E.ENOENT };
			case N.HOME:
				if (name === 'user') {
					const r = await getattr(homeIno);
					return r.value < 0 ? r : { value: 0, node: { kind: N.REAL, path, attr: r.attr } };
				}
				return { value: -E.ENOENT };
			case N.BIN: {
				const i = binIndex(name);
				if (i < 0) return { value: -E.ENOENT };
				return { value: 0, node: synth(N.BINFILE, BIN_INO_BASE + i, S_IFREG | 0o755, path) };
			}
			case N.REAL: {
				const r = await lookup(dir.attr.ino, name);
				return r.value < 0 ? r : { value: 0, node: { kind: N.REAL, path, attr: r.attr } };
			}
			default:
				return { value: -E.ENOTDIR };
		}
	};

	const walk = async (path, follow) => {
		let pending = path;
		let hops = 0;
		for (;;) {
			let cur = synth(N.ROOT, 1, S_IFDIR | 0o755, '/');
			const names = pending.slice(1) ? pending.slice(1).split('/') : [];
			let again = false;
			let failed = null;
			for (let i = 0; i < names.length; i++) {
				const last = i === names.length - 1;
				if (!isDir(cur)) {
					failed = -E.ENOTDIR;
					break;
				}
				const r = await step(cur, names[i]);
				if (r.value < 0) {
					failed = r.value;
					break;
				}
				const next = r.node;
				if (isLink(next) && (!last || follow)) {
					const dir = parentOf(next.path);
					const target = next.attr.target ?? '';
					const base = target[0] === '/' ? target : join(dir, target);
					const rest = names.slice(i + 1).join('/');
					const joined = rest ? join(base, rest) : base;
					if (++hops > MAX_HOPS) {
						failed = -E.ELOOP;
						break;
					}
					pending = norm(joined);
					again = true;
					break;
				}
				cur = next;
			}
			if (again) continue;
			if (failed !== null) return { value: failed };
			return { value: 0, node: cur };
		}
	};

	const walkParent = async (path) => {
		const n = normPath(path);
		if (n.value < 0) return n;
		if (n.path === '/') return { value: -E.EBUSY };
		const r = await walk(parentOf(n.path), true);
		if (r.value < 0) return r;
		if (!isDir(r.node)) return { value: -E.ENOTDIR };
		return { value: 0, dir: r.node, name: baseOf(n.path) };
	};
	const walkPath = async (path, follow) => {
		const n = normPath(path);
		if (n.value < 0) return n;
		return walk(n.path, follow);
	};
	const synthRefuses = (dir) => (dir.kind === N.BIN ? -E.EROFS : -E.EACCES);

	const fdNew = (real, dir, h, ino, flags, path) => {
		for (let i = 3; i < MAX_FDS; i++) {
			if (fds[i]) continue;
			fds[i] = { real, dir, h, ino, flags, pos: 0, path };
			return i;
		}
		return -E.EINVAL;
	};
	const fdGet = (fd) => (Number.isInteger(fd) && fd >= 0 && fd < MAX_FDS ? fds[fd] : null);

	const api = {
		async open(path, flags, mode = 0) {
			const acc = flags & O.ACCMODE;
			let created = false;
			let node;
			let r;
			if (flags & O.CREAT) {
				r = await walkParent(path);
				if (r.value === -E.EBUSY) return { value: -E.EISDIR };
				if (r.value < 0) return r;
				const { dir, name } = r;
				let s = await step(dir, name);
				if (s.value === -E.ENOENT && dir.kind === N.REAL) {
					const m = await attrOp(OP.MKNOD, { dir: dir.attr.ino, name, mode: S_IFREG | (mode & 0o7777) });
					if (m.value < 0) return m;
					node = { kind: N.REAL, path: join(dir.path, name), attr: m.attr };
					created = true;
				} else if (s.value === -E.ENOENT) {
					return { value: synthRefuses(dir) };
				} else if (s.value === 0 && flags & O.EXCL) {
					return { value: -E.EEXIST };
				} else if (s.value === 0 && isLink(s.node) && !(flags & O.NOFOLLOW)) {
					s = await walkPath(path, true);
					if (s.value < 0) return s;
					node = s.node;
				} else if (s.value < 0) {
					return s;
				} else {
					node = s.node;
				}
			} else {
				r = await walkPath(path, !(flags & O.NOFOLLOW));
				if (r.value < 0) return r;
				node = r.node;
			}
			let value = 0;
			if (isLink(node)) value = -E.ELOOP;
			else if (flags & O.DIRECTORY && !isDir(node)) value = -E.ENOTDIR;
			else if (isDir(node) && (acc !== O.RDONLY || flags & (O.TRUNC | O.CREAT))) value = -E.EISDIR;
			else if (node.kind === N.BINFILE && (acc !== O.RDONLY || flags & O.TRUNC)) value = -E.EROFS;
			if (value < 0) return { value };
			if (isDir(node) || node.kind !== N.REAL) return { value: fdNew(false, isDir(node), 0, node.attr.ino, flags, node.path) };
			if (flags & O.TRUNC && acc !== O.RDONLY && !created) {
				const t = await attrOp(OP.SETATTR, { ino: node.attr.ino, size: 0 });
				if (t.value < 0) return { value: t.value };
			}
			const o = await send(OP.OPEN, 0, flags, { ino: node.attr.ino });
			if (o.value <= 0) return { value: o.value };
			const fd = fdNew(true, false, o.value, node.attr.ino, flags, node.path);
			if (fd < 0) await send(OP.CLOSE, o.value, 0, null);
			return { value: fd };
		},
		async close(fd) {
			const f = fdGet(fd);
			if (!f) return { value: -E.EBADF };
			if (f.real) await send(OP.CLOSE, f.h, 0, null);
			fds[fd] = null;
			return { value: 0 };
		},
		async readAt(fd, n, pos) {
			const f = fdGet(fd);
			if (!f || (f.flags & O.ACCMODE) === O.WRONLY) return { value: -E.EBADF };
			if (f.dir) return { value: -E.EISDIR };
			if (n < 0) return { value: -E.EINVAL };
			if (!f.real) return { value: 0, bytes: new Uint8Array(0) };
			const r = await send(OP.READ, f.h, n, pos === undefined ? null : { pos });
			if (r.value < 0) return { value: r.value };
			if (r.value > n || !r.bytes || r.bytes.length < 8 + r.value) return { value: -E.EIO };
			return { value: r.value, bytes: r.bytes.slice(8, 8 + r.value) };
		},
		async writeAt(fd, data, pos) {
			const f = fdGet(fd);
			if (!f || (f.flags & O.ACCMODE) === O.RDONLY) return { value: -E.EBADF };
			if (f.dir) return { value: -E.EISDIR };
			if (!f.real) return { value: -E.EROFS };
			if (data.length === 0) return { value: 0 };
			const r = await send(OP.WRITE, f.h, 0, pos === undefined ? null : { pos }, data);
			return { value: r.value };
		},
		read: (fd, n) => api.readAt(fd, n),
		write: (fd, data) => api.writeAt(fd, data),
		async pread(fd, n, offset) {
			if (fdGet(fd) && offset < 0) return { value: -E.EINVAL };
			return api.readAt(fd, n, offset);
		},
		async pwrite(fd, data, offset) {
			if (fdGet(fd) && offset < 0) return { value: -E.EINVAL };
			return api.writeAt(fd, data, offset);
		},
		async lseek(fd, offset, whence) {
			const f = fdGet(fd);
			if (!f) return { value: -E.EBADF };
			if (!f.real) {
				const base = whence === 0 ? 0 : whence === 1 ? f.pos : -1;
				if (base < 0 || base + offset < 0) return { value: -E.EINVAL };
				f.pos = base + offset;
				return { value: f.pos };
			}
			const r = await sendJson(OP.SEEK, f.h, 0, { offset, whence });
			return { value: r.value < 0 ? r.value : r.json.pos };
		},
		async ftruncate(fd, length) {
			const f = fdGet(fd);
			if (!f) return { value: -E.EBADF };
			if ((f.flags & O.ACCMODE) === O.RDONLY || !f.real || length < 0) return { value: -E.EINVAL };
			const r = await sendJson(OP.HSETATTR, f.h, 0, { size: length });
			return { value: r.value };
		},
		async truncate(path, length) {
			if (length < 0) return { value: -E.EINVAL };
			const r = await walkPath(path, true);
			if (r.value < 0) return r;
			if (isDir(r.node)) return { value: -E.EISDIR };
			if (r.node.kind !== N.REAL) return { value: -E.EROFS };
			const t = await attrOp(OP.SETATTR, { ino: r.node.attr.ino, size: length });
			return { value: t.value };
		},
		async stat(path) {
			const r = await walkPath(path, true);
			return r.value < 0 ? r : { value: 0, attr: r.node.attr };
		},
		async lstat(path) {
			const r = await walkPath(path, false);
			return r.value < 0 ? r : { value: 0, attr: r.node.attr };
		},
		async fstat(fd) {
			const f = fdGet(fd);
			if (!f) return { value: -E.EBADF };
			if (f.real) {
				const r = await sendJson(OP.HSTAT, f.h, 0, null);
				return r.value < 0 ? { value: r.value } : { value: r.value, attr: attrFrom(r.json) };
			}
			return api.stat(f.path);
		},
		async make(path, op, mode, target) {
			const r = await walkParent(path);
			if (r.value === -E.EBUSY) return { value: -E.EEXIST };
			if (r.value < 0) return r;
			if (r.dir.kind !== N.REAL) {
				const s = await step(r.dir, r.name);
				if (s.value === 0) return { value: -E.EEXIST };
				if (s.value === -E.ENOENT) return { value: synthRefuses(r.dir) };
				return s;
			}
			const args = op === OP.MKNOD ? { dir: r.dir.attr.ino, name: r.name, mode } : { dir: r.dir.attr.ino, name: r.name, target };
			const m = await attrOp(op, args);
			return { value: m.value };
		},
		mkdir: (path, mode) => api.make(path, OP.MKNOD, S_IFDIR | (mode & 0o7777)),
		symlink: (target, path) => (target == null ? { value: -E.EINVAL } : api.make(path, OP.SYMLINK, 0, target)),
		async removeEntry(path, op) {
			const r = await walkParent(path);
			if (r.value < 0) return { value: op === OP.UNLINK && r.value === -E.EBUSY ? -E.EISDIR : r.value };
			if (r.dir.kind !== N.REAL) {
				const s = await step(r.dir, r.name);
				if (s.value < 0) return s;
				if (op === OP.UNLINK) return { value: isDir(s.node) ? -E.EISDIR : -E.EROFS };
				return { value: isDir(s.node) ? -E.EBUSY : -E.ENOTDIR };
			}
			const x = await sendJson(op, 0, 0, { dir: r.dir.attr.ino, name: r.name });
			return { value: x.value };
		},
		unlink: (path) => api.removeEntry(path, OP.UNLINK),
		rmdir: (path) => api.removeEntry(path, OP.RMDIR),
		async rename(from, to) {
			const a = await walkParent(from);
			if (a.value < 0) return a;
			const b = await walkParent(to);
			if (b.value < 0) return b;
			if (a.dir.kind !== N.REAL) {
				const s = await step(a.dir, a.name);
				return s.value === 0 ? { value: -E.EBUSY } : s;
			}
			if (b.dir.kind !== N.REAL) return { value: -E.EXDEV };
			const x = await sendJson(OP.RENAME, 0, 0, { odir: a.dir.attr.ino, oname: a.name, ndir: b.dir.attr.ino, nname: b.name });
			return { value: x.value };
		},
		async readlink(path) {
			const r = await walkPath(path, false);
			if (r.value < 0) return r;
			if (!isLink(r.node)) return { value: -E.EINVAL };
			const x = await sendJson(OP.READLINK, 0, 0, { ino: r.node.attr.ino });
			if (x.value < 0) return { value: x.value };
			const target = typeof x.json?.target === 'string' ? x.json.target : '';
			return { value: encoder.encode(target).length, target };
		},
		async chmod(path, mode) {
			const r = await walkPath(path, true);
			if (r.value < 0) return r;
			if (r.node.kind !== N.REAL)
				return { value: r.node.kind === N.BIN || r.node.kind === N.BINFILE ? -E.EROFS : -E.EPERM };
			const t = await attrOp(OP.SETATTR, { ino: r.node.attr.ino, mode: mode & 0o7777 });
			return { value: t.value };
		},
		async readdir(path) {
			const r = await walkPath(path, true);
			if (r.value < 0) return r;
			if (!isDir(r.node)) return { value: -E.ENOTDIR };
			if (r.node.kind === N.ROOT) return { value: 3, names: ['bin', 'home', 'tmp'] };
			if (r.node.kind === N.HOME) return { value: 1, names: ['user'] };
			if (r.node.kind === N.BIN) return { value: bins.length, names: [...bins] };
			const x = await sendJson(OP.READDIR, 0, 0, { ino: r.node.attr.ino });
			if (x.value < 0) return { value: x.value };
			const names = [];
			for (const e of x.json?.entries ?? []) if (Array.isArray(e) && typeof e[0] === 'string') names.push(e[0]);
			return { value: names.length, names };
		},
	};
	return { api, trace, OP };
};
