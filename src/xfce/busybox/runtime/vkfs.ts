// vibeOS process runtime: kernel file descriptors and the shared file
// system in Emscripten's FS. Translated from
// wasm/xfce/session-wasm/proc/vibeos-kfd.js (vibeOS), object and function
// order kept. The heap copies of the original (malloc, HEAPU8, HEAP32) are
// plain byte arrays here; the C entry points it calls are kfd.ts's.

import { FS } from './emscripten-fs.js';
import { mod } from './module.ts';
import { kfdRead, kfdWrite, kfdMask, kfdWinsize, kfdOpenDevice, kfsCall } from './kfd.ts';

const errLine = (s: string) => mod().printErr?.(s);

export const VKFS: any = {
	root: null,
	ptsRoot: null,
	nodes: new Map<number, any>(),
	refs: new Map<number, number>(),
	PTM: 1,
	PTS: 2,
	PIPE_R: 3,
	PIPE_W: 4,

	mount() {
		return FS.createNode(null, '/', 0o40777, 0);
	},

	node(id: number, kind: number) {
		let node = VKFS.nodes.get(id);
		if (!node) {
			const mode = kind === VKFS.PIPE_R || kind === VKFS.PIPE_W ? 0o10600 : 0o20620;
			node = FS.createNode(VKFS.root, `k${id}`, mode, kind <= VKFS.PTS ? FS.makedev(kind === VKFS.PTM ? 5 : 136, 2) : 0);
			node.vkid = id;
			VKFS.nodes.set(id, node);
		}
		return node;
	},

	tty(id: number) {
		return {
			ops: {
				ioctl_tiocgwinsz() {
					const ws = kfdWinsize(id);
					if (ws == null) return [24, 80];
					return ws;
				},
			},
		};
	},

	path(kind: number, id: number, index: number) {
		if (kind === VKFS.PTM) return '/dev/ptmx';
		if (kind === VKFS.PTS) return `/dev/pts/${index}`;
		return `pipe:[${id}]`;
	},

	adopt(stream: any, id: number, kind: number, flags: number, index: number) {
		stream.node = VKFS.node(id, kind);
		stream.path = VKFS.path(kind, id, index);
		stream.flags = flags & ~0o2000000;
		stream.seekable = false;
		stream.stream_ops = VKFS.ops;
		stream.vk = { id, kind, index };
		stream.cloexec = (flags & 0o2000000) !== 0;
		if (kind === VKFS.PTM || kind === VKFS.PTS) stream.tty = VKFS.tty(id);
		VKFS.refs.set(id, (VKFS.refs.get(id) || 0) + 1);
		return stream;
	},

	create(fd: number, id: number, kind: number, flags: number, index: number) {
		if (fd >= 0 && FS.streams[fd]) FS.close(FS.streams[fd]);
		const stream = FS.createStream({ position: 0 }, fd);
		return VKFS.adopt(stream, id, kind, flags, index);
	},

	unref(id: number) {
		const n = (VKFS.refs.get(id) || 0) - 1;
		if (n > 0) {
			VKFS.refs.set(id, n);
			return;
		}
		VKFS.refs.delete(id);
		VKFS.nodes.delete(id);
		mod().vibeosProc!.k({ op: 13, token: 0, as: 0, a: id, b: 0, c: 0, bytes: null });
	},

	changed(id: number) {
		const node = VKFS.nodes.get(id);
		if (node && node.notifyListeners) node.notifyListeners(1 | 4 | 16);
	},

	openDevice(stream: any, which: number, index: number) {
		const r = kfdOpenDevice(which, index, stream.flags);
		if (r.id < 0) throw new FS.ErrnoError(-r.id);
		const kind = which === 0 ? VKFS.PTM : VKFS.PTS;
		VKFS.adopt(stream, r.id, kind, stream.flags, r.index);
		if (which === 0) VKFS.ptsNode(r.index);
	},

	ptsNode(index: number) {
		try {
			return FS.lookupNode(VKFS.ptsRoot, `${index}`);
		} catch (e) {
			return null;
		}
	},

	ptsFs: {
		mount() {
			const root = FS.createNode(null, '/', 0o40755, 0);
			root.node_ops = VKFS.ptsFs.dirOps;
			root.stream_ops = {};
			return root;
		},
		dirOps: {
			getattr(node: any) {
				return VKFS.stat(node, 4096);
			},
			setattr() {},
			lookup(parent: any, name: string) {
				if (!/^[0-9]+$/.test(name)) throw new FS.ErrnoError(44);
				const index = Number(name);
				const node = FS.createNode(parent, name, 0o20620, FS.makedev(136, index & 0xff));
				node.node_ops = { getattr: (n: any) => VKFS.stat(n, 0), setattr() {} };
				node.stream_ops = { open: (stream: any) => VKFS.openDevice(stream, 1, index) };
				return node;
			},
			readdir() {
				return ['.', '..'];
			},
		},
	},

	stat(node: any, size: number) {
		const now = new Date();
		return {
			dev: 22, ino: node.id, mode: node.mode, nlink: 1, uid: 0, gid: 5, rdev: node.rdev,
			size, atime: now, mtime: now, ctime: now, blksize: 4096, blocks: 0,
		};
	},

	ops: {
		read(stream: any, buffer: Uint8Array, offset: number, length: number) {
			const nonblock = (stream.flags & 0o4000) ? 1 : 0;
			const r = kfdRead(stream.vk.id, length, nonblock);
			if (r.n < 0) throw new FS.ErrnoError(-r.n);
			buffer.set(r.bytes.subarray(0, r.n), offset);
			return r.n;
		},
		write(stream: any, buffer: Uint8Array, offset: number, length: number) {
			const nonblock = (stream.flags & 0o4000) ? 1 : 0;
			if (length === 0) return 0;
			const n = kfdWrite(stream.vk.id, buffer.subarray(offset, offset + length), nonblock);
			if (n < 0) throw new FS.ErrnoError(-n);
			return n;
		},
		poll(stream: any) {
			return kfdMask(stream.vk.id);
		},
		dup(stream: any) {
			VKFS.refs.set(stream.vk.id, (VKFS.refs.get(stream.vk.id) || 0) + 1);
			stream.cloexec = false;
		},
		close(stream: any) {
			VKFS.unref(stream.vk.id);
		},
		llseek() {
			throw new FS.ErrnoError(70);
		},
		getattr(stream: any) {
			return VKFS.stat(stream.node, 0);
		},
		ioctl() {
			return -59;
		},
	},

	inheritable: (): any[] => [],
	ignored: (): number[] => [],
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const VKFILES: any = {
	OP: {
		LOOKUP: 1, GETATTR: 2, SETATTR: 3, MKNOD: 4, SYMLINK: 5, READLINK: 6, UNLINK: 7, RMDIR: 8,
		RENAME: 9, READDIR: 10, OPEN: 11, CLOSE: 12, READ: 13, WRITE: 14, SEEK: 15, HSTAT: 16,
		HSETATTR: 17, ADOPT: 18, STATFS: 19, IOCTL: 20, FSYNC: 21, FALLOCATE: 22,
	},
	CHUNK: 262144,
	gen: null as Int32Array | null,
	slots: null as Int32Array | null,
	refs: new Map<number, number>(),
	whole: new Map<number, any>(),
	WHOLE: 61440,
	implicit: false,

	generation() {
		return Atomics.load(VKFILES.gen, 0);
	},

	slot(ino: number) {
		return Atomics.load(VKFILES.slots, ino & (VKFILES.slots.length - 1));
	},

	fresh(node: any) {
		if (node.kattr?.v) return false;
		if (node.kgen !== VKFILES.generation()) return false;
		return VKFILES.slots === null || node.kslot === VKFILES.slot(node.kino);
	},

	entryFresh(parent: any, node: any) {
		if (!VKFILES.fresh(node)) return false;
		return VKFILES.slots === null || node.kdir === VKFILES.slot(parent.kino);
	},

	// one request: [u32 JSON length][JSON][DATA] in, the reply value and a
	// copy of its payload out (vibeos_kfs_call (), at most WANT bytes as the
	// C side's buffer holds; the original's buffer is max (in, want, 4096))
	call(op: number, a: number, b: number, args: any, data: Uint8Array | null, want = 65536) {
		const json = args ? encoder.encode(JSON.stringify(args)) : new Uint8Array(0);
		const dlen = data ? data.length : 0;
		const input = new Uint8Array(4 + json.length + dlen);
		new DataView(input.buffer).setUint32(0, json.length, true);
		input.set(json, 4);
		if (dlen) input.set(data!, 4 + json.length);
		const cap = Math.max(input.length, want, 4096);
		const r = kfsCall(op, a, b, input, cap);
		return { value: r.value, bytes: r.payload.slice() };
	},

	ask(op: number, args: any, a = 0, b = 0, data: Uint8Array | null = null) {
		const r = VKFILES.call(op, a, b, args, data);
		if (r.value < 0) throw new FS.ErrnoError(-r.value);
		return r.bytes.length ? JSON.parse(decoder.decode(r.bytes)) : {};
	},

	post(op: number, a: number, b: number) {
		mod().vibeosProc!.k({ op: 18, token: 0, as: 0, a: op, b: a, c: b, bytes: null });
	},

	mount(mount: any) {
		const attr = VKFILES.ask(VKFILES.OP.GETATTR, { ino: mount.opts.ino });
		const root = FS.createNode(null, '/', attr.mode, 0);
		VKFILES.adoptAttr(root, attr);
		return root;
	},

	setOps(node: any) {
		if (FS.isDir(node.mode)) {
			node.node_ops = VKFILES.dirOps;
			node.stream_ops = VKFILES.dirStreamOps;
		} else if (FS.isLink(node.mode)) {
			node.node_ops = VKFILES.linkOps;
			node.stream_ops = {};
		} else {
			node.node_ops = VKFILES.fileOps;
			node.stream_ops = VKFILES.fileStreamOps;
		}
	},

	adoptAttr(node: any, attr: any) {
		node.kino = attr.ino;
		node.mode = attr.mode;
		node.kattr = attr;
		node.kgen = attr.g;
		node.kslot = attr.gn;
		node.link = attr.target;
		VKFILES.setOps(node);
	},

	cached(parent: any, name: string) {
		const hash = FS.hashName(parent.id, name);
		for (let node = FS.nameTable[hash]; node; node = node.name_next) {
			if (node.parent.id === parent.id && node.name === name) return node;
		}
		return null;
	},

	bind(parent: any, name: string, attr: any) {
		const old = VKFILES.cached(parent, name);
		if (old && old.mounted) return old;
		if (old && attr && old.kino === attr.ino && ((old.mode ^ attr.mode) & 0o170000) === 0 && !old.mounted) {
			VKFILES.adoptAttr(old, attr);
			old.kdir = attr.gd;
			return old;
		}
		if (old && !old.mounted) FS.hashRemoveNode(old);
		if (!attr) return null;
		const node = FS.createNode(parent, name, attr.mode, attr.rdev || 0);
		VKFILES.adoptAttr(node, attr);
		node.kdir = attr.gd;
		return node;
	},

	lookupNode(parent: any, name: string) {
		const errCode = FS.mayLookup(parent);
		if (errCode) throw new FS.ErrnoError(errCode);
		const old = VKFILES.cached(parent, name);
		if (old && (old.mounted || VKFILES.entryFresh(parent, old))) return old;
		if (!old && VKFILES.absent(parent, name)) throw new FS.ErrnoError(44);
		const g = VKFILES.generation();
		const s = VKFILES.slots ? VKFILES.slot(parent.kino) : 0;
		let attr = null;
		try {
			attr = VKFILES.ask(VKFILES.OP.LOOKUP, { dir: parent.kino, name });
		} catch (e: any) {
			if (e.errno !== 44) throw e;
		}
		if (old && old.mounted) return old;
		const node = VKFILES.bind(parent, name, attr);
		if (!node) {
			if (!(parent.kattr && parent.kattr.v)) VKFILES.missing(parent, g, s).add(name);
			throw new FS.ErrnoError(44);
		}
		return node;
	},

	missing(parent: any, g: number, s: number) {
		let m = parent.kmiss;
		if (!m || m.g !== g || m.s !== s) m = parent.kmiss = { g, s, names: new Set(), all: false };
		if (m.names.size >= 4096) m.names.clear();
		return m.names;
	},

	absent(parent: any, name: string) {
		const m = parent.kmiss;
		if (!m || m.g !== VKFILES.generation()) return false;
		if (VKFILES.slots !== null && m.s !== VKFILES.slot(parent.kino)) return false;
		return m.all || m.names.has(name);
	},

	attr(node: any) {
		let attr = node.kattr;
		if (!attr || !VKFILES.fresh(node)) {
			attr = VKFILES.ask(VKFILES.OP.GETATTR, { ino: node.kino });
			VKFILES.adoptAttr(node, attr);
		}
		return VKFILES.stat(attr);
	},

	stat(attr: any) {
		return {
			dev: 0x5653, ino: attr.ino, mode: attr.mode, nlink: attr.nlink, uid: attr.uid, gid: attr.gid,
			rdev: attr.rdev || 0, size: attr.size, atime: new Date(attr.atime), mtime: new Date(attr.mtime),
			ctime: new Date(attr.ctime), blksize: 4096, blocks: Math.ceil(attr.size / 512),
		};
	},

	setArgs(attr: any) {
		const args: any = {};
		['mode', 'size', 'atime', 'mtime', 'ctime'].forEach((k) => {
			if (attr[k] != null) args[k] = attr[k];
		});
		if (attr.timestamp != null && args.ctime == null) args.ctime = attr.timestamp;
		return args;
	},

	ref(h: number) {
		VKFILES.refs.set(h, (VKFILES.refs.get(h) || 0) + 1);
	},

	unref(h: number) {
		const n = (VKFILES.refs.get(h) || 0) - 1;
		if (n > 0) {
			VKFILES.refs.set(h, n);
			return;
		}
		VKFILES.refs.delete(h);
		VKFILES.whole.delete(h);
		VKFILES.post(VKFILES.OP.CLOSE, h, 0);
	},

	local(h: number) {
		const copy = VKFILES.whole.get(h);
		if (!copy) return null;
		if (copy.attr.g === VKFILES.generation() && VKFILES.slots !== null && copy.attr.gn === VKFILES.slot(copy.attr.ino)) return copy;
		VKFILES.unlocal(h);
		return null;
	},

	unlocal(h: number) {
		const copy = VKFILES.whole.get(h);
		if (!copy) return;
		VKFILES.whole.delete(h);
		if (copy.pos) VKFILES.ask(VKFILES.OP.SEEK, { offset: copy.pos, whence: 0 }, h);
	},

	adoptFd(fd: number, h: number, flags: number) {
		const info = VKFILES.ask(VKFILES.OP.ADOPT, null, h);
		let node = null;
		if (info.path) {
			try {
				node = FS.lookupPath(info.path, { follow: false }).node;
				if (node.kino !== info.attr.ino) node = null;
			} catch (e) {
				node = null;
			}
		}
		if (!node) {
			const root = VKFILES.mountRoot(info.root);
			node = FS.createNode(root, `.vibeos-handle-${h}`, info.attr.mode, 0);
			FS.hashRemoveNode(node);
			VKFILES.adoptAttr(node, info.attr);
		}
		if (FS.streams[fd]) FS.close(FS.streams[fd]);
		const stream = FS.createStream({
			node, path: info.path || FS.getPath(node), flags: info.flags, seekable: true, position: info.pos,
			stream_ops: node.stream_ops, ungotten: [], error: false,
		}, fd);
		stream.kh = h;
		VKFILES.ref(h);
		return stream;
	},

	mounts: [] as any[],

	mountProc(path: string, ino: number) {
		let fd = null;
		if (path === '/proc') {
			try {
				fd = FS.lookupPath('/proc/self/fd').node.mount.type;
			} catch (e) {}
		}
		try {
			FS.mkdirTree(path);
			FS.mount(VKFILES, { ino }, path);
			VKFILES.mounts.push({ path, ino });
		} catch (e) {
			errLine(`vibeos-kfd: cannot mount ${path}: ${e}`);
			return;
		}
		if (fd) {
			try {
				FS.mount(fd, {}, '/proc/self/fd');
			} catch (e) {
				errLine(`vibeos-kfd: cannot mount /proc/self/fd: ${e}`);
			}
		}
	},

	mountRoot(ino: number) {
		const m = VKFILES.mounts.find((x: any) => x.ino === ino) || VKFILES.mounts[0];
		return FS.lookupPath(m.path).node;
	},

	dirOps: {
		getattr: (node: any) => VKFILES.attr(node),
		setattr(node: any, attr: any) {
			VKFILES.adoptAttr(node, VKFILES.ask(VKFILES.OP.SETATTR, { ino: node.kino, ...VKFILES.setArgs(attr) }));
		},
		lookup: (parent: any, name: string) => VKFILES.lookupNode(parent, name),
		mknod(parent: any, name: string, mode: number, dev: number) {
			if (!FS.isDir(mode) && !FS.isFile(mode)) throw new FS.ErrnoError(63);
			const attr = VKFILES.ask(VKFILES.OP.MKNOD, { dir: parent.kino, name, mode });
			return VKFILES.bind(parent, name, attr);
		},
		symlink(parent: any, name: string, target: string) {
			const attr = VKFILES.ask(VKFILES.OP.SYMLINK, { dir: parent.kino, name, target });
			return VKFILES.bind(parent, name, attr);
		},
		rename(node: any, dir: any, name: string) {
			VKFILES.ask(VKFILES.OP.RENAME, { odir: node.parent.kino, oname: node.name, ndir: dir.kino, nname: name });
			node.name = name;
			node.kgen = -1;
		},
		unlink(parent: any, name: string) {
			VKFILES.ask(VKFILES.OP.UNLINK, { dir: parent.kino, name });
		},
		rmdir(parent: any, name: string) {
			VKFILES.ask(VKFILES.OP.RMDIR, { dir: parent.kino, name });
		},
		readdir(node: any) {
			const g = VKFILES.generation();
			const s = VKFILES.slots ? VKFILES.slot(node.kino) : 0;
			const res = VKFILES.ask(VKFILES.OP.READDIR, { ino: node.kino });
			res.entries.forEach(([name, attr]: [string, any]) => {
				attr.g = res.g;
				attr.gd = res.gd;
				VKFILES.bind(node, name, attr);
			});
			if (!(node.kattr && node.kattr.v)) {
				VKFILES.missing(node, g, s);
				node.kmiss.all = true;
			}
			return ['.', '..', ...res.entries.map((e: any) => e[0])];
		},
	},

	fileOps: {
		getattr: (node: any) => VKFILES.attr(node),
		setattr(node: any, attr: any) {
			VKFILES.adoptAttr(node, VKFILES.ask(VKFILES.OP.SETATTR, { ino: node.kino, ...VKFILES.setArgs(attr) }));
		},
	},

	linkOps: {
		getattr: (node: any) => VKFILES.attr(node),
		setattr() {},
		readlink(node: any) {
			if (node.link == null || !VKFILES.fresh(node)) {
				node.link = VKFILES.ask(VKFILES.OP.READLINK, { ino: node.kino }).target;
			}
			return node.link;
		},
	},

	dirStreamOps: {
		llseek(stream: any, offset: number, whence: number) {
			const position = whence === 1 ? stream.position + offset : whence === 2 ? offset : offset;
			if (position < 0) throw new FS.ErrnoError(28);
			return position;
		},
	},

	fileStreamOps: {
		open(stream: any) {
			if (stream.kh) return;
			const flags = stream.flags & ~0o2000000;
			const ask = (flags & 3) === 0 && VKFILES.slots !== null ? { ino: stream.node.kino, whole: VKFILES.WHOLE } : { ino: stream.node.kino };
			const r = VKFILES.call(VKFILES.OP.OPEN, 0, flags, ask, null, VKFILES.WHOLE + 4096);
			if (r.value < 0) throw new FS.ErrnoError(-r.value);
			stream.kh = r.value;
			VKFILES.ref(stream.kh);
			if (r.bytes.length >= 4) {
				const n = new DataView(r.bytes.buffer, r.bytes.byteOffset, 4).getUint32(0, true);
				const attr = JSON.parse(decoder.decode(r.bytes.subarray(4, 4 + n)));
				VKFILES.whole.set(stream.kh, { data: r.bytes.subarray(4 + n), attr, pos: 0 });
			}
		},
		dup(stream: any) {
			if (stream.kh) VKFILES.ref(stream.kh);
		},
		close(stream: any) {
			if (stream.kh) VKFILES.unref(stream.kh);
		},
		getattr(stream: any) {
			const copy = VKFILES.local(stream.kh);
			if (copy) return VKFILES.stat(copy.attr);
			const attr = VKFILES.ask(VKFILES.OP.HSTAT, null, stream.kh);
			return VKFILES.stat(attr);
		},
		setattr(stream: any, attr: any) {
			VKFILES.unlocal(stream.kh);
			VKFILES.ask(VKFILES.OP.HSETATTR, VKFILES.setArgs(attr), stream.kh);
		},
		read(stream: any, buffer: Uint8Array, offset: number, length: number, position: number) {
			const implicit = VKFILES.implicit;
			VKFILES.implicit = false;
			const copy = VKFILES.local(stream.kh);
			if (copy) {
				const start = implicit ? copy.pos : position;
				const end = Math.min(copy.data.length, start + length);
				const n = Math.max(0, end - start);
				if (n) buffer.set(copy.data.subarray(start, end), offset);
				if (implicit) {
					copy.pos = start + n;
					stream.position = start;
				}
				return n;
			}
			let done = 0;
			while (done < length) {
				const want = Math.min(length - done, VKFILES.CHUNK);
				const r = VKFILES.call(VKFILES.OP.READ, stream.kh, want, { pos: implicit ? -1 : position + done }, null, want + 8);
				if (r.value < 0) {
					if (done) break;
					throw new FS.ErrnoError(-r.value);
				}
				if (implicit && done === 0) stream.position = new DataView(r.bytes.buffer).getFloat64(0, true);
				buffer.set(r.bytes.subarray(8, 8 + r.value), offset + done);
				done += r.value;
				if (r.value < want) break;
			}
			return done;
		},
		write(stream: any, buffer: Uint8Array, offset: number, length: number, position: number) {
			const implicit = VKFILES.implicit;
			VKFILES.implicit = false;
			if (length === 0) return 0;
			VKFILES.unlocal(stream.kh);
			let done = 0;
			while (done < length) {
				const n = Math.min(length - done, VKFILES.CHUNK);
				const data = buffer.subarray(offset + done, offset + done + n);
				const r = VKFILES.call(VKFILES.OP.WRITE, stream.kh, 0, { pos: implicit ? -1 : position + done }, data, 16);
				if (r.value < 0) {
					if (done) break;
					throw new FS.ErrnoError(-r.value);
				}
				if (implicit && done === 0) stream.position = new DataView(r.bytes.buffer).getFloat64(0, true);
				done += r.value;
				if (r.value < n) break;
			}
			return done;
		},
		llseek(stream: any, offset: number, whence: number) {
			const copy = VKFILES.local(stream.kh);
			if (copy && (whence === 0 || whence === 1 || whence === 2)) {
				const pos = (whence === 0 ? 0 : whence === 1 ? copy.pos : copy.data.length) + offset;
				if (!(pos >= 0)) throw new FS.ErrnoError(28);
				copy.pos = pos;
				return pos;
			}
			return VKFILES.ask(VKFILES.OP.SEEK, { offset, whence }, stream.kh).pos;
		},
	},

	collectOwn(dir: string) {
		const out: any[] = [];
		const walk = (path: string) => {
			let names: string[];
			try {
				names = FS.readdir(path);
			} catch (e) {
				return;
			}
			names.forEach((name) => {
				if (name === '.' || name === '..') return;
				const child = `${path}/${name}`;
				const st = FS.lstat(child);
				if (FS.isLink(st.mode)) {
					out.push({ path: child, mode: st.mode, link: FS.readlink(child) });
				} else if (FS.isDir(st.mode)) {
					out.push({ path: child, mode: st.mode });
					walk(child);
				} else if (FS.isFile(st.mode)) {
					out.push({ path: child, mode: st.mode, data: FS.readFile(child) });
				}
			});
		};
		walk(dir);
		return out;
	},

	seed(e: any) {
		try {
			FS.lstat(e.path);
			return;
		} catch (absent) {}
		try {
			if (e.link != null) FS.symlink(e.link, e.path);
			else if (e.data == null) FS.mkdir(e.path, e.mode & 0o7777);
			else FS.writeFile(e.path, e.data, { mode: e.mode & 0o7777 });
		} catch (x) {
			errLine(`vibeos-kfd: cannot copy ${e.path} into the shared file system: ${x}`);
		}
	},

	setup(mounts: [string, number][], gen: SharedArrayBuffer, slots: SharedArrayBuffer | null, proc: [string, number][] = [], devices: [string, number] | null = null) {
		VKFILES.gen = new Int32Array(gen);
		VKFILES.slots = slots ? new Int32Array(slots) : null;
		VKFILES.mounts = mounts.map(([path, ino]) => ({ path, ino }));
		VKFILES.mounts.forEach((m: any) => {
			if (m.path === '/dev') return;
			FS.mkdirTree(m.path);
			const own = VKFILES.collectOwn(m.path);
			FS.mount(VKFILES, { ino: m.ino }, m.path);
			own.forEach(VKFILES.seed);
		});
		const lookupNode = FS.lookupNode;
		const dev = devices ? { path: devices[0], ino: devices[1] } : null;
		FS.lookupNode = (parent: any, name: string) => {
			if (dev && FS.getPath(parent) === '/dev' && /^loop[0-9]+(?:p[0-9]+)?$/.test(name)) {
				const attr = VKFILES.ask(VKFILES.OP.LOOKUP, { dir: dev.ino, name });
				return VKFILES.bind(parent, name, attr);
			}
			return parent.kino != null ? VKFILES.lookupNode(parent, name) : lookupNode(parent, name);
		};
		const readdir = FS.readdir;
		FS.readdir = (path: string) => {
			const names = readdir(path);
			if (dev && path === '/dev') {
				const entries = VKFILES.ask(VKFILES.OP.READDIR, { ino: dev.ino }).entries;
				return [...new Set([...names, ...entries.filter(([name]: [string]) => /^loop[0-9]+(?:p[0-9]+)?$/.test(name)).map(([name]: [string]) => name)])];
			}
			return names;
		};
		proc.forEach(([path, ino]) => VKFILES.mountProc(path, ino));
		const statfsNode = FS.statfsNode;
		FS.statfsNode = (node: any) => {
			const stats = statfsNode(node);
			if (node && node.mount && node.mount.type === VKFILES) {
				const r = VKFILES.call(VKFILES.OP.STATFS, 0, 0, { ino: node.mount.opts.ino }, null, 4096);
				if (r.value === 0 && r.bytes.length) Object.assign(stats, JSON.parse(decoder.decode(r.bytes)));
			}
			return stats;
		};
		const read = FS.read;
		FS.read = function (stream: any, buffer: Uint8Array, offset: number, length: number, position?: number) {
			VKFILES.implicit = stream.kh != null && position === undefined;
			try {
				return read.apply(this, arguments as any);
			} finally {
				VKFILES.implicit = false;
			}
		};
		const write = FS.write;
		FS.write = function (stream: any, buffer: Uint8Array, offset: number, length: number, position?: number, canOwn?: boolean) {
			VKFILES.implicit = stream.kh != null && position === undefined;
			try {
				return write.apply(this, arguments as any);
			} finally {
				VKFILES.implicit = false;
			}
		};
	},
};

// vibeos_kfd_js_setup ()
export function vibeosKfdJsSetup(): void {
	const m = mod();
	const proc = m.vibeosProc;
	m.vibeosK = VKFS;
	VKFS.root = FS.mount(VKFS, {}, null).mount.root || null;
	if (!VKFS.root) VKFS.root = FS.lookupPath('/').node;
	try {
		FS.mkdir('/dev/pts');
	} catch (e) {}
	VKFS.ptsRoot = FS.mount(VKFS.ptsFs, {}, '/dev/pts');
	VKFS.ptsRoot = FS.lookupPath('/dev/pts').node;
	FS.registerDevice(FS.makedev(5, 2), { open: (stream: any) => VKFS.openDevice(stream, 0, 0) });
	try {
		FS.mkdev('/dev/ptmx', 0o666, FS.makedev(5, 2));
	} catch (e) {}
	FS.registerDevice(FS.makedev(5, 0), { open: (stream: any) => VKFS.openDevice(stream, 2, 0) });

	if (proc && proc.kfs) {
		m.vibeosFiles = VKFILES;
		VKFILES.setup(proc.kfs.mounts, proc.kfs.gen, proc.kfs.slots, proc.kfs.proc || [], proc.kfs.devices);
		if (proc.cwd) {
			try {
				FS.chdir(proc.cwd);
			} catch (e) {
				errLine(`vibeos-kfd: no working directory ${proc.cwd}: ${e}`);
			}
		}
	}

	(proc && proc.fds || []).forEach((d: any) => {
		if (d.kh != null && proc!.kfs) {
			try {
				VKFILES.adoptFd(d.fd, d.kh, d.flags);
			} catch (e) {
				errLine(`vibeos-kfd: cannot adopt file handle ${d.kh} as fd ${d.fd}: ${e}`);
			}
			return;
		}
		if (d.path != null) {
			try {
				if (FS.streams[d.fd]) FS.close(FS.streams[d.fd]);
				const s = FS.open(d.path, d.flags);
				if (s.fd !== d.fd) {
					FS.dupStream(s, d.fd);
					FS.close(s);
				}
				if (d.pos) FS.streams[d.fd].position = d.pos;
			} catch (e) {
				errLine(`vibeos-kfd: cannot reopen ${d.path} as fd ${d.fd}: ${e}`);
			}
			return;
		}
		VKFS.create(d.fd, d.id, d.kind, d.flags, d.index);
	});
	VKFS.inheritable = () => {
		const list: any[] = [];
		FS.streams.forEach((s: any, fd: number) => {
			if (!s || (s.cloexec ?? ((s.flags & 0o2000000) !== 0))) return;
			if (s.vk) list.push({ fd, id: s.vk.id, flags: s.flags });
			else if (s.kh) {
				VKFILES.unlocal(s.kh);
				list.push({ fd, kh: s.kh, flags: s.flags });
			}
		});
		return list;
	};
	VKFS.ignored = () => [];
}

// vibeos_kfd_js_id (): the endpoint behind FD (0: none), INFO [kind, flags]
export function vibeosKfdJsId(fd: number, info: number[]): number {
	const s = FS.streams[fd];
	if (!s || !s.vk) return 0;
	info[0] = s.vk.kind;
	info[1] = s.flags;
	return s.vk.id;
}

export function vibeosKfdJsCreate(id: number, kind: number, flags: number, index: number): number {
	try {
		return VKFS.create(-1, id, kind, flags, index).fd;
	} catch (e: any) {
		return -(e.errno || 33);
	}
}

export function vibeosKfdJsCloexec(fd: number, set: number): number {
	const s = FS.streams[fd];
	if (!s) return -8;
	if (set < 0) return (s.cloexec ?? ((s.flags & 0o2000000) !== 0)) ? 1 : 0;
	s.cloexec = !!set;
	return 0;
}

// vibeos_kfd_js_snapshot (): [fd, kind (1 kernel, 2 file by path, 3
// local), id, flags | cloexec << 30] for every open descriptor
export function vibeosKfdJsSnapshot(max: number): number[][] {
	const out: number[][] = [];
	FS.streams.forEach((s: any, fd: number) => {
		if (!s || out.length >= max) return;
		const cloexec = (s.cloexec ?? ((s.flags & 0o2000000) !== 0)) ? 1 : 0;
		let kind = 3;
		let id = 0;
		if (s.vk) {
			kind = 1;
			id = s.vk.id;
		} else if (s.node && s.node.rdev === FS.makedev(5, 0)) {
			kind = 3;
		} else if (s.node && s.path && (FS.isFile(s.node.mode) || FS.isChrdev(s.node.mode))) {
			kind = 2;
		}
		out.push([fd, kind, id, ((s.flags & ~0o2000000 & 0x3fffffff) | (cloexec << 30)) | 0]);
	});
	return out;
}

// vibeos_kfd_js_path (): the path, offset, flags and kernel handle of FD
// (a path is shorter than PATH_MAX, so stringToUTF8 never cuts it)
export function vibeosKfdJsPath(fd: number): { path: string; pos: number; flags: number; kh: number } | null {
	const s = FS.streams[fd];
	if (!s || !s.path) return null;
	if (s.kh) VKFILES.unlocal(s.kh);
	return { path: s.path, pos: s.position || 0, flags: s.flags, kh: s.kh || 0 };
}

export function vibeosKfdJsBlockIoctl(fd: number, req: number, arg: Uint8Array | null): number {
	const s = FS.getStream(fd);
	if (!s?.kh || (s.node.mode & 0o170000) !== 0o060000) return -52;
	const range = req === 0x1277 || req === 0x127f;
	const n = range ? 16 : ((req >>> 0) === 0x80081272 || (req >>> 0) === 0x80041272 ? 8 : 4);
	if (!arg || arg.length < n) return -21;
	const r = VKFILES.call(VKFILES.OP.IOCTL, s.kh, req >>> 0, {}, range ? arg.slice(0, 16) : null, range ? 0 : 8);
	if (r.value >= 0 && !range && r.bytes?.length) arg.set(r.bytes.subarray(0, arg.length));
	return r.value;
}

export function vibeosKfdJsSharedSync(fd: number): number {
	const s = FS.getStream(fd);
	if (!s?.kh) return -52;
	return VKFILES.call(VKFILES.OP.FSYNC, s.kh, 0, {}, null, 0).value;
}
