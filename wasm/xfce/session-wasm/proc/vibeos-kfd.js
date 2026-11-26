/* vibeOS process runtime: kernel file descriptors and the shared file
 * system in Emscripten's FS. Linked with --js-library into every program of
 * the process runtime (see vibeos-kfd.c, docs/VIBEOS_SESSION.md and
 * docs/XFCE_TERMINAL_WASM.md).
 *
 * A kernel file descriptor is an FS stream whose stream_ops send read and
 * write to the page kernel through the C side (vibeos_kfd_read (),
 * vibeos_kfd_write ()), and whose poll answers from the readiness the
 * kernel last reported (vibeos_kfd_mask ()). Each kernel endpoint has one
 * node here, the wait queue of poll () and epoll. The device nodes
 * /dev/ptmx, /dev/pts/N and /dev/tty open kernel endpoints.
 *
 * The shared file system ($VKFILES) is an FS mount type for the home
 * directory and /tmp. The files live in the page kernel (www/kernel-fs.mjs);
 * every operation is a request (vibeos_kfs_call ()). The process keeps no
 * file data; it keeps the nodes it looked up and their attributes, stamped
 * with the kernel's change counter, a word in shared memory that the kernel
 * increments on every change by any process. A cached lookup or attribute
 * is used only while that counter is unchanged, so every process sees
 * every completed change. An open file is a kernel file handle with the
 * offset in the kernel, so descriptors passed to other programs share it.
 *
 * All of it runs on the module's main runtime thread, where Emscripten's
 * FS lives; the C entry points are proxied there. */

addToLibrary({
	$VKFS__deps: ['$FS', 'vibeos_kfd_read', 'vibeos_kfd_write', 'vibeos_kfd_mask', 'vibeos_kfd_winsize',
		'vibeos_kfd_open_device', 'malloc', 'free'],
	$VKFS: {
		root: null,
		nodes: new Map(),
		refs: new Map(),
		// endpoint kinds (vibeos-kfd-internal.h)
		PTM: 1,
		PTS: 2,
		PIPE_R: 3,
		PIPE_W: 4,

		mount() {
			return FS.createNode(null, '/', 0o40777, 0);
		},

		node(id, kind) {
			let node = VKFS.nodes.get(id);
			if (!node) {
				const mode = kind === VKFS.PIPE_R || kind === VKFS.PIPE_W ? 0o10600 : 0o20620;
				node = FS.createNode(VKFS.root, `k${id}`, mode, kind <= VKFS.PTS ? FS.makedev(kind === VKFS.PTM ? 5 : 136, 2) : 0);
				node.vkid = id;
				VKFS.nodes.set(id, node);
			}
			return node;
		},

		// Emscripten's own ioctl syscall (isatty () calls it directly)
		// consults stream.tty for TIOCGWINSZ
		tty(id) {
			return {
				ops: {
					ioctl_tiocgwinsz() {
						const ws = _malloc(8);
						try {
							const res = _vibeos_kfd_winsize(id, ws);
							if (res < 0) return [24, 80];
							return [HEAP16[ws >> 1], HEAP16[(ws >> 1) + 1]];
						} finally {
							_free(ws);
						}
					}
				}
			};
		},

		path(kind, id, index) {
			if (kind === VKFS.PTM) return '/dev/ptmx';
			if (kind === VKFS.PTS) return `/dev/pts/${index}`;
			return `pipe:[${id}]`;
		},

		// turns STREAM (a new FS stream, or one being opened) into the
		// endpoint's stream
		adopt(stream, id, kind, flags, index) {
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

		create(fd, id, kind, flags, index) {
			if (fd >= 0 && FS.streams[fd]) FS.close(FS.streams[fd]);
			const stream = FS.createStream({ position: 0 }, fd);
			return VKFS.adopt(stream, id, kind, flags, index);
		},

		unref(id) {
			const n = (VKFS.refs.get(id) || 0) - 1;
			if (n > 0) {
				VKFS.refs.set(id, n);
				return;
			}
			VKFS.refs.delete(id);
			VKFS.nodes.delete(id);
			// the kernel: this process holds the endpoint no more
			Module.vibeosProc.k({ op: 13, token: 0, as: 0, a: id, b: 0, c: 0, bytes: null });
		},

		changed(id) {
			const node = VKFS.nodes.get(id);
			if (node && node.notifyListeners) node.notifyListeners(1 | 4 | 16);
		},

		// opening /dev/ptmx (0), /dev/pts/N (1) or /dev/tty (2)
		openDevice(stream, which, index) {
			const out = _malloc(4);
			try {
				const id = _vibeos_kfd_open_device(which, index, stream.flags, out);
				if (id < 0) throw new FS.ErrnoError(-id);
				const kind = which === 0 ? VKFS.PTM : VKFS.PTS;
				VKFS.adopt(stream, id, kind, stream.flags, HEAP32[out >> 2]);
				if (which === 0) VKFS.ptsNode(HEAP32[out >> 2]);
			} finally {
				_free(out);
			}
		},

		// /dev/pts/N exists for every pty the kernel has; lookups make the
		// node, opening it asks the kernel
		ptsNode(index) {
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
				getattr(node) {
					return VKFS.stat(node, 4096);
				},
				setattr() {},
				lookup(parent, name) {
					if (!/^[0-9]+$/.test(name)) throw new FS.ErrnoError(44);
					const index = Number(name);
					const node = FS.createNode(parent, name, 0o20620, FS.makedev(136, index & 0xff));
					node.node_ops = { getattr: (n)=>VKFS.stat(n, 0), setattr() {} };
					node.stream_ops = { open: (stream)=>VKFS.openDevice(stream, 1, index) };
					return node;
				},
				readdir() {
					return ['.', '..'];
				}
			}
		},

		stat(node, size) {
			const now = new Date();
			return {
				dev: 22, ino: node.id, mode: node.mode, nlink: 1, uid: 0, gid: 5, rdev: node.rdev,
				size, atime: now, mtime: now, ctime: now, blksize: 4096, blocks: 0
			};
		},

		ops: {
			read(stream, buffer, offset, length) {
				const nonblock = (stream.flags & 0o4000) ? 1 : 0;
				if (buffer.buffer === HEAP8.buffer) {
					const n = _vibeos_kfd_read(stream.vk.id, buffer.byteOffset + offset, length, nonblock);
					if (n < 0) throw new FS.ErrnoError(-n);
					return n;
				}
				const tmp = _malloc(length || 1);
				try {
					const n = _vibeos_kfd_read(stream.vk.id, tmp, length, nonblock);
					if (n < 0) throw new FS.ErrnoError(-n);
					buffer.set(HEAPU8.subarray(tmp, tmp + n), offset);
					return n;
				} finally {
					_free(tmp);
				}
			},
			write(stream, buffer, offset, length) {
				const nonblock = (stream.flags & 0o4000) ? 1 : 0;
				if (length === 0) return 0;
				if (buffer.buffer === HEAP8.buffer) {
					const n = _vibeos_kfd_write(stream.vk.id, buffer.byteOffset + offset, length, nonblock);
					if (n < 0) throw new FS.ErrnoError(-n);
					return n;
				}
				const tmp = _malloc(length);
				try {
					HEAPU8.set(buffer.subarray(offset, offset + length), tmp);
					const n = _vibeos_kfd_write(stream.vk.id, tmp, length, nonblock);
					if (n < 0) throw new FS.ErrnoError(-n);
					return n;
				} finally {
					_free(tmp);
				}
			},
			poll(stream) {
				return _vibeos_kfd_mask(stream.vk.id);
			},
			dup(stream) {
				VKFS.refs.set(stream.vk.id, (VKFS.refs.get(stream.vk.id) || 0) + 1);
				stream.cloexec = false;
			},
			close(stream) {
				VKFS.unref(stream.vk.id);
			},
			llseek() {
				throw new FS.ErrnoError(70);	// ESPIPE
			},
			getattr(stream) {
				return VKFS.stat(stream.node, 0);
			},
			ioctl(stream, request, argp) {
				// FIONREAD through Emscripten's own syscall; libc's ioctl ()
				// goes to vibeos-kfd.c
				return -59;
			}
		}
	},


	// the shared file system: an FS mount type whose files live in the
	// kernel (www/kernel-fs.mjs). Operation numbers are those of
	// kernel-fs.mjs (OP), errno values WASI's (the processes' libc).
	$VKFILES__deps: ['$FS', '$mmapAlloc', 'vibeos_kfs_call', 'malloc', 'free'],
	$VKFILES: {
		OP: {
			LOOKUP: 1, GETATTR: 2, SETATTR: 3, MKNOD: 4, SYMLINK: 5, READLINK: 6, UNLINK: 7, RMDIR: 8,
			RENAME: 9, READDIR: 10, OPEN: 11, CLOSE: 12, READ: 13, WRITE: 14, SEEK: 15, HSTAT: 16,
			HSETATTR: 17, ADOPT: 18, STATFS: 19, IOCTL: 20, FSYNC: 21, FALLOCATE: 22
		},
		// the largest read or write one request carries (the reply must
		// fit the inbox ring of vibeos-proc.c, 1 MiB)
		CHUNK: 262144,
		gen: null,
		// the server's per-inode counters (null: a server without them,
		// whose one counter moves for every change)
		slots: null,
		scratch: 0,
		scratchCap: 0,
		depth: 0,
		refs: new Map(),
		// handle -> { data, attr, pos } of a small file opened read-only whole
		// (see open ()); READ, SEEK and HSTAT of it are answered here
		whole: new Map(),
		// the largest file the server sends whole on OPEN
		WHOLE: 61440,
		implicit: false,
		encoder: null,
		decoder: null,

		generation() {
			return Atomics.load(VKFILES.gen, 0);
		},

		slot(ino) {
			return Atomics.load(VKFILES.slots, ino & (VKFILES.slots.length - 1));
		},

		// whether NODE's attributes are the server's: neither the counter
		// for everything nor the node's own slot moved since they came
		fresh(node) {
			if(node.kattr?.v)return false;
			if (node.kgen !== VKFILES.generation()) return false;
			return VKFILES.slots === null || node.kslot === VKFILES.slot(node.kino);
		},

		// whether NODE is still child NAME of PARENT with these attributes:
		// fresh, and the directory's slot did not move either
		entryFresh(parent, node) {
			if (!VKFILES.fresh(node)) return false;
			return VKFILES.slots === null || node.kdir === VKFILES.slot(parent.kino);
		},

		// one request: OP with A, B, the JSON arguments ARGS and the bytes
		// DATA, with room for a reply of WANT bytes. Returns { value, bytes }
		// (bytes: a copy of the reply payload). A request may run while an
		// outer one waits (the wait serves calls proxied from other
		// threads), so a nested request gets its own buffer.
		call(op, a, b, args, data, want = 65536) {
			const json = args ? (VKFILES.encoder ||= new TextEncoder()).encode(JSON.stringify(args)) : new Uint8Array(0);
			const dlen = data ? data.length : 0;
			const inLen = 4 + json.length + dlen;
			const cap = Math.max(inLen, want, 4096);
			let buf = 0;
			let own = false;
			if (VKFILES.depth === 0 && cap <= VKFILES.scratchCap) {
				buf = VKFILES.scratch;
			} else if (VKFILES.depth === 0 && cap <= 1 << 20) {
				if (VKFILES.scratch) _free(VKFILES.scratch);
				VKFILES.scratchCap = Math.max(cap, 65536);
				VKFILES.scratch = _malloc(VKFILES.scratchCap + 8);
				buf = VKFILES.scratch;
			} else {
				buf = _malloc(cap + 8);
				own = true;
			}
			if (!buf) throw new FS.ErrnoError(48);	// ENOMEM
			VKFILES.depth++;
			try {
				new DataView(HEAPU8.buffer, buf, 4).setUint32(0, json.length, true);
				HEAPU8.set(json, buf + 4);
				if (dlen) HEAPU8.set(data, buf + 4 + json.length);
				const outLen = buf + ((cap + 3) & ~3);
				const value = _vibeos_kfs_call(op, a, b, buf, inLen, buf, cap, outLen);
				const n = HEAP32[outLen >> 2];
				return { value, bytes: n > 0 ? HEAPU8.slice(buf, buf + n) : new Uint8Array(0) };
			} finally {
				VKFILES.depth--;
				if (own) _free(buf);
			}
		},

		// a request whose reply is JSON; throws the errno
		ask(op, args, a = 0, b = 0, data = null) {
			const r = VKFILES.call(op, a, b, args, data);
			if (r.value < 0) throw new FS.ErrnoError(-r.value);
			return r.bytes.length ? JSON.parse((VKFILES.decoder ||= new TextDecoder()).decode(r.bytes)) : {};
		},

		// a request without a reply, in order with every other request
		post(op, a, b) {
			Module.vibeosProc.k({ op: 18, token: 0, as: 0, a: op, b: a, c: b, bytes: null });
		},

		mount(mount) {
			const attr = VKFILES.ask(VKFILES.OP.GETATTR, { ino: mount.opts.ino });
			const root = FS.createNode(null, '/', attr.mode, 0);
			VKFILES.adoptAttr(root, attr);
			return root;
		},

		setOps(node) {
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

		adoptAttr(node, attr) {
			node.kino = attr.ino;
			node.mode = attr.mode;
			node.kattr = attr;
			node.kgen = attr.g;
			node.kslot = attr.gn;
			node.link = attr.target;
			VKFILES.setOps(node);
		},

		// the cached child NAME of PARENT, without asking anyone
		cached(parent, name) {
			const hash = FS.hashName(parent.id, name);
			for (let node = FS.nameTable[hash]; node; node = node.name_next) {
				if (node.parent.id === parent.id && node.name === name) return node;
			}
			return null;
		},

		// the node for child NAME of PARENT with ATTR (null: there is
		// none): the cached node when it is the same file, else a new one.
		// ATTR.gd is the directory's slot when the entry was read
		bind(parent, name, attr) {
			const old = VKFILES.cached(parent, name);
			// a mount point keeps its node: a second node for the name would
			// hide the mount from later lookups (readdir () binds every name)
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

		// FS.lookupNode for directories of this file system: a cached node
		// while the counters are the ones it was looked up at, and ENOENT
		// for a name the directory did not have while they still are
		lookupNode(parent, name) {
			const errCode = FS.mayLookup(parent);
			if (errCode) throw new FS.ErrnoError(errCode);
			const old = VKFILES.cached(parent, name);
			if (old && (old.mounted || VKFILES.entryFresh(parent, old))) return old;
			if (!old && VKFILES.absent(parent, name)) throw new FS.ErrnoError(44);
			// read before asking: a new entry the reply misses moves them after
			const g = VKFILES.generation();
			const s = VKFILES.slots ? VKFILES.slot(parent.kino) : 0;
			let attr = null;
			try {
				attr = VKFILES.ask(VKFILES.OP.LOOKUP, { dir: parent.kino, name });
			} catch (e) {
				if (e.errno !== 44) throw e;
			}
			if (old && old.mounted) return old;
			const node = VKFILES.bind(parent, name, attr);
			if (!node) {
				// ATTR.v: a directory whose names come and go without the
				// counters moving (/proc, kernel-proc.mjs)
				if (!(parent.kattr && parent.kattr.v)) VKFILES.missing(parent, g, s).add(name);
				throw new FS.ErrnoError(44);
			}
			return node;
		},

		// the names PARENT is known not to have while the shared counter is
		// G and its slot S (garcon probes every data directory for each menu
		// file and .directory entry, most of them absent)
		missing(parent, g, s) {
			let m = parent.kmiss;
			if (!m || m.g !== g || m.s !== s) m = parent.kmiss = { g, s, names: new Set(), all: false };
			if (m.names.size >= 4096) m.names.clear();
			return m.names;
		},

		absent(parent, name) {
			const m = parent.kmiss;
			if (!m || m.g !== VKFILES.generation()) return false;
			if (VKFILES.slots !== null && m.s !== VKFILES.slot(parent.kino)) return false;
			return m.all || m.names.has(name);
		},

		attr(node) {
			let attr = node.kattr;
			if (!attr || !VKFILES.fresh(node)) {
				attr = VKFILES.ask(VKFILES.OP.GETATTR, { ino: node.kino });
				VKFILES.adoptAttr(node, attr);
			}
			return VKFILES.stat(attr);
		},

		stat(attr) {
			return {
				dev: 0x5653, ino: attr.ino, mode: attr.mode, nlink: attr.nlink, uid: attr.uid, gid: attr.gid,
				rdev: attr.rdev || 0, size: attr.size, atime: new Date(attr.atime), mtime: new Date(attr.mtime),
				ctime: new Date(attr.ctime), blksize: 4096, blocks: Math.ceil(attr.size / 512)
			};
		},

		// the attributes setattr () passes: mode, size, atime, mtime,
		// ctime, timestamp (chown: only the change time)
		setArgs(attr) {
			const args = {};
			['mode', 'size', 'atime', 'mtime', 'ctime'].forEach((k)=>{
				if (attr[k] != null) args[k] = attr[k];
			});
			if (attr.timestamp != null && args.ctime == null) args.ctime = attr.timestamp;
			return args;
		},

		ref(h) {
			VKFILES.refs.set(h, (VKFILES.refs.get(h) || 0) + 1);
		},

		unref(h) {
			const n = (VKFILES.refs.get(h) || 0) - 1;
			if (n > 0) {
				VKFILES.refs.set(h, n);
				return;
			}
			VKFILES.refs.delete(h);
			VKFILES.whole.delete(h);
			VKFILES.post(VKFILES.OP.CLOSE, h, 0);
		},

		// the bytes of handle H while they are the server's: neither the
		// counter for everything nor the file's slot moved since the OPEN
		// that sent them. Else the copy goes and the server has the offset
		// back, and the caller asks the server.
		local(h) {
			const copy = VKFILES.whole.get(h);
			if (!copy) return null;
			if (copy.attr.g === VKFILES.generation() && VKFILES.slots !== null && copy.attr.gn === VKFILES.slot(copy.attr.ino)) return copy;
			VKFILES.unlocal(h);
			return null;
		},

		// handle H's offset to the server, before it reads or writes the
		// handle itself or passes it to another process (execve (), spawn),
		// which then shares that offset
		unlocal(h) {
			const copy = VKFILES.whole.get(h);
			if (!copy) return;
			VKFILES.whole.delete(h);
			if (copy.pos) VKFILES.ask(VKFILES.OP.SEEK, { offset: copy.pos, whence: 0 }, h);
		},

		// a descriptor inherited across spawn or execve (): the parent's
		// open file description, handle H, at descriptor FD
		adoptFd(fd, h, flags) {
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
				// unlinked (or renamed out of reach): a node of its own
				// that no lookup finds
				const root = VKFILES.mountRoot(info.root);
				node = FS.createNode(root, `.vibeos-handle-${h}`, info.attr.mode, 0);
				FS.hashRemoveNode(node);
				VKFILES.adoptAttr(node, info.attr);
			}
			if (FS.streams[fd]) FS.close(FS.streams[fd]);
			const stream = FS.createStream({
				node, path: info.path || FS.getPath(node), flags: info.flags, seekable: true, position: info.pos,
				stream_ops: node.stream_ops, ungotten: [], error: false
			}, fd);
			stream.kh = h;
			VKFILES.ref(h);
			return stream;
		},

		mounts: [],

		// mounts the kernel's tree INO at PATH (/proc, /sys). Emscripten's
		// /proc/self/fd (the open descriptors, which only this process
		// knows) moves onto the kernel's /proc/PID/fd, where /proc/self
		// points
		mountProc(path, ino) {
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
				err(`vibeos-kfd: cannot mount ${path}: ${e}`);
				return;
			}
			if (fd) {
				try {
					FS.mount(fd, {}, '/proc/self/fd');
				} catch (e) {
					err(`vibeos-kfd: cannot mount /proc/self/fd: ${e}`);
				}
			}
		},

		mountRoot(ino) {
			const m = VKFILES.mounts.find((x)=>x.ino === ino) || VKFILES.mounts[0];
			return FS.lookupPath(m.path).node;
		},

		dirOps: {
			getattr: (node)=>VKFILES.attr(node),
			setattr(node, attr) {
				VKFILES.adoptAttr(node, VKFILES.ask(VKFILES.OP.SETATTR, { ino: node.kino, ...VKFILES.setArgs(attr) }));
			},
			lookup: (parent, name)=>VKFILES.lookupNode(parent, name),
			mknod(parent, name, mode, dev) {
				if (!FS.isDir(mode) && !FS.isFile(mode)) throw new FS.ErrnoError(63);	// EPERM
				const attr = VKFILES.ask(VKFILES.OP.MKNOD, { dir: parent.kino, name, mode });
				return VKFILES.bind(parent, name, attr);
			},
			symlink(parent, name, target) {
				const attr = VKFILES.ask(VKFILES.OP.SYMLINK, { dir: parent.kino, name, target });
				return VKFILES.bind(parent, name, attr);
			},
			rename(node, dir, name) {
				VKFILES.ask(VKFILES.OP.RENAME, { odir: node.parent.kino, oname: node.name, ndir: dir.kino, nname: name });
				node.name = name;
				node.kgen = -1;
			},
			unlink(parent, name) {
				VKFILES.ask(VKFILES.OP.UNLINK, { dir: parent.kino, name });
			},
			rmdir(parent, name) {
				VKFILES.ask(VKFILES.OP.RMDIR, { dir: parent.kino, name });
			},
			readdir(node) {
				const g = VKFILES.generation();
				const s = VKFILES.slots ? VKFILES.slot(node.kino) : 0;
				const res = VKFILES.ask(VKFILES.OP.READDIR, { ino: node.kino });
				// the entries' attributes come along, so getdents () and the
				// stat () calls that usually follow need no more requests
				res.entries.forEach(([name, attr])=>{
					attr.g = res.g;
					attr.gd = res.gd;
					VKFILES.bind(node, name, attr);
				});
				// every other name is absent until the counters move: the
				// listing's names are bound above, so a lookup finds them first
				if (!(node.kattr && node.kattr.v)) {
					VKFILES.missing(node, g, s);
					node.kmiss.all = true;
				}
				return ['.', '..', ...res.entries.map((e)=>e[0])];
			}
		},

		fileOps: {
			getattr: (node)=>VKFILES.attr(node),
			setattr(node, attr) {
				VKFILES.adoptAttr(node, VKFILES.ask(VKFILES.OP.SETATTR, { ino: node.kino, ...VKFILES.setArgs(attr) }));
			}
		},

		linkOps: {
			getattr: (node)=>VKFILES.attr(node),
			setattr() {},
			readlink(node) {
				if (node.link == null || !VKFILES.fresh(node)) {
					node.link = VKFILES.ask(VKFILES.OP.READLINK, { ino: node.kino }).target;
				}
				return node.link;
			}
		},

		dirStreamOps: {
			llseek(stream, offset, whence) {
				const position = whence === 1 ? stream.position + offset : whence === 2 ? offset : offset;
				if (position < 0) throw new FS.ErrnoError(28);
				return position;
			}
		},

		fileStreamOps: {
			open(stream) {
				if (stream.kh) return;
				const flags = stream.flags & ~0o2000000;
				// O_RDONLY: the server may send a small file whole (src/dom/nativeFs.ts
				// OPEN); one that does not know the argument sends none
				const ask = (flags & 3) === 0 && VKFILES.slots !== null ? { ino: stream.node.kino, whole: VKFILES.WHOLE } : { ino: stream.node.kino };
				const r = VKFILES.call(VKFILES.OP.OPEN, 0, flags, ask, null, VKFILES.WHOLE + 4096);
				if (r.value < 0) throw new FS.ErrnoError(-r.value);
				stream.kh = r.value;
				VKFILES.ref(stream.kh);
				if (r.bytes.length >= 4) {
					const n = new DataView(r.bytes.buffer, r.bytes.byteOffset, 4).getUint32(0, true);
					const attr = JSON.parse((VKFILES.decoder ||= new TextDecoder()).decode(r.bytes.subarray(4, 4 + n)));
					VKFILES.whole.set(stream.kh, { data: r.bytes.subarray(4 + n), attr, pos: 0 });
				}
			},
			dup(stream) {
				if (stream.kh) VKFILES.ref(stream.kh);
			},
			close(stream) {
				if (stream.kh) VKFILES.unref(stream.kh);
			},
			getattr(stream) {
				const copy = VKFILES.local(stream.kh);
				if (copy) return VKFILES.stat(copy.attr);
				const attr = VKFILES.ask(VKFILES.OP.HSTAT, null, stream.kh);
				return VKFILES.stat(attr);
			},
			setattr(stream, attr) {
				VKFILES.unlocal(stream.kh);
				VKFILES.ask(VKFILES.OP.HSETATTR, VKFILES.setArgs(attr), stream.kh);
			},
			// POSITION is the stream's own unless the caller gave one
			// (pread ()); then the kernel's offset of the handle is used and
			// advanced, and the stream's follows it (FS.read adds the count)
			read(stream, buffer, offset, length, position) {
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
			write(stream, buffer, offset, length, position) {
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
			llseek(stream, offset, whence) {
				const copy = VKFILES.local(stream.kh);
				if (copy && (whence === 0 || whence === 1 || whence === 2)) {
					const pos = (whence === 0 ? 0 : whence === 1 ? copy.pos : copy.data.length) + offset;
					if (!(pos >= 0)) throw new FS.ErrnoError(28);	// EINVAL
					copy.pos = pos;
					return pos;
				}
				return VKFILES.ask(VKFILES.OP.SEEK, { offset, whence }, stream.kh).pos;
			},
			// a private copy of the range; MAP_SHARED writes reach the file
			// through msync () and munmap ()
			mmap(stream, length, position, prot, flags) {
				const ptr = mmapAlloc(length);
				if (!ptr) throw new FS.ErrnoError(48);
				const copy = VKFILES.local(stream.kh);
				if (copy) {
					HEAPU8.set(copy.data.subarray(Math.min(position, copy.data.length), Math.min(position + length, copy.data.length)), ptr);
					return { ptr, allocated: true };
				}
				let done = 0;
				while (done < length) {
					const want = Math.min(length - done, VKFILES.CHUNK);
					const r = VKFILES.call(VKFILES.OP.READ, stream.kh, want, { pos: position + done }, null, want + 8);
					if (r.value <= 0) break;
					HEAPU8.set(r.bytes.subarray(8, 8 + r.value), ptr + done);
					done += r.value;
				}
				return { ptr, allocated: true };
			},
			msync(stream, buffer, offset, length, mmapFlags) {
				let done = 0;
				while (done < length) {
					const n = Math.min(length - done, VKFILES.CHUNK);
					const r = VKFILES.call(VKFILES.OP.WRITE, stream.kh, 0, { pos: offset + done }, buffer.subarray(done, done + n), 16);
					if (r.value <= 0) break;
					done += r.value;
				}
				return 0;
			}
		},

		// [{ path, mode, link, data }] below DIR in MEMFS, parents first
		collectOwn(dir) {
			const out = [];
			const walk = (path)=>{
				let names;
				try {
					names = FS.readdir(path);
				} catch (e) {
					return;
				}
				names.forEach((name)=>{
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

		seed(e) {
			try {
				FS.lstat(e.path);
				return;
			} catch (absent) {}
			try {
				if (e.link != null) FS.symlink(e.link, e.path);
				else if (e.data == null) FS.mkdir(e.path, e.mode & 0o7777);
				else FS.writeFile(e.path, e.data, { mode: e.mode & 0o7777 });
			} catch (x) {
				err(`vibeos-kfd: cannot copy ${e.path} into the shared file system: ${x}`);
			}
		},

		// mounts the shared file system at each [path, kernel inode] of
		// MOUNTS; GEN is the kernel's change counter, SLOTS its per-inode
		// counters (absent: GEN moves for every change)
		// PROC: the kernel's /proc and /sys mounts (kernel-proc.mjs)
		setup(mounts, gen, slots, proc = [], devices = null) {
			VKFILES.gen = new Int32Array(gen);
			VKFILES.slots = slots ? new Int32Array(slots) : null;
			VKFILES.mounts = mounts.map(([path, ino])=>({ path, ino }));
			VKFILES.mounts.forEach((m)=>{
				if(m.path==='/dev')return; // preserve MEMFS character devices and devpts
				FS.mkdirTree(m.path);
				// what the program's own data package put under the mount
				// point (a runtime without a root file system); it is copied
				// into the shared file system where that has no such name
				const own = VKFILES.collectOwn(m.path);
				FS.mount(VKFILES, { ino: m.ino }, m.path);
				own.forEach(VKFILES.seed);
			});
			const lookupNode = FS.lookupNode;
			const dev=devices ? {path:devices[0],ino:devices[1]} : null;
			FS.lookupNode = (parent, name)=>{
				if(dev && FS.getPath(parent)==='/dev' && /^loop[0-9]+(?:p[0-9]+)?$/.test(name)){
					const attr=VKFILES.ask(VKFILES.OP.LOOKUP,{dir:dev.ino,name});
					return VKFILES.bind(parent,name,attr);
				}
				return parent.kino != null ? VKFILES.lookupNode(parent,name) : lookupNode(parent,name);
			};
			const readdir=FS.readdir;
			FS.readdir=path=>{
				const names=readdir(path);
				if(dev&&path==='/dev'){
					const entries=VKFILES.ask(VKFILES.OP.READDIR,{ino:dev.ino}).entries;
					return [...new Set([...names,...entries.filter(([name])=>/^loop[0-9]+(?:p[0-9]+)?$/.test(name)).map(([name])=>name)])];
				}
				return names;
			};
			// after the lookup above, which asks again for names of /proc
			proc.forEach(([path, ino])=>VKFILES.mountProc(path, ino));
			// statvfs () of a mount of the kernel: its capacity is the
			// kernel's to know (the browser's storage for the home, none
			// for /proc); Emscripten's figures are placeholders. A kernel
			// without an answer (ENOSYS) leaves them.
			const statfsNode = FS.statfsNode;
			FS.statfsNode = (node)=>{
				const stats = statfsNode(node);
				if (node && node.mount && node.mount.type === VKFILES) {
					const r = VKFILES.call(VKFILES.OP.STATFS, 0, 0, { ino: node.mount.opts.ino }, null, 4096);
					if (r.value === 0 && r.bytes.length) Object.assign(stats, JSON.parse((VKFILES.decoder ||= new TextDecoder()).decode(r.bytes)));
				}
				return stats;
			};
			// whether a read or write uses the stream's offset (see read ())
			const read = FS.read;
			FS.read = function (stream, buffer, offset, length, position) {
				VKFILES.implicit = stream.kh != null && position === undefined;
				try {
					return read.apply(this, arguments);
				} finally {
					VKFILES.implicit = false;
				}
			};
			const write = FS.write;
			FS.write = function (stream, buffer, offset, length, position, canOwn) {
				VKFILES.implicit = stream.kh != null && position === undefined;
				try {
					return write.apply(this, arguments);
				} finally {
					VKFILES.implicit = false;
				}
			};
		}
	},

	vibeos_kfd_js_setup__deps: ['$VKFS', '$VKFILES'],
	vibeos_kfd_js_setup__proxy: 'sync',
	vibeos_kfd_js_setup: () => {
		const proc = Module.vibeosProc;
		Module.vibeosK = VKFS;
		VKFS.root = FS.mount(VKFS, {}, null).mount.root || null;
		if (!VKFS.root) VKFS.root = FS.lookupPath('/').node;
		try {
			FS.mkdir('/dev/pts');
		} catch (e) {}
		VKFS.ptsRoot = FS.mount(VKFS.ptsFs, {}, '/dev/pts');
		VKFS.ptsRoot = FS.lookupPath('/dev/pts').node;
		FS.registerDevice(FS.makedev(5, 2), { open: (stream)=>VKFS.openDevice(stream, 0, 0) });
		try {
			FS.mkdev('/dev/ptmx', 0o666, FS.makedev(5, 2));
		} catch (e) {}
		// /dev/tty is the controlling terminal (ENXIO without one)
		FS.registerDevice(FS.makedev(5, 0), { open: (stream)=>VKFS.openDevice(stream, 2, 0) });

		// the shared file system, then the working directory in it
		if (proc && proc.kfs) {
			Module.vibeosFiles = VKFILES;
			VKFILES.setup(proc.kfs.mounts, proc.kfs.gen, proc.kfs.slots, proc.kfs.proc || [], proc.kfs.devices);
			if (proc.cwd) {
				try {
					FS.chdir(proc.cwd);
				} catch (e) {
					err(`vibeos-kfd: no working directory ${proc.cwd}: ${e}`);
				}
			}
		}

		// descriptors from the parent: [{ fd, id, kind, flags, index }],
		// [{ fd, kh, flags }] for a file of the shared file system and
		// [{ fd, path, flags, pos }] for one of this program's own
		(proc && proc.fds || []).forEach((d)=>{
			if (d.kh != null && proc.kfs) {
				try {
					VKFILES.adoptFd(d.fd, d.kh, d.flags);
				} catch (e) {
					err(`vibeos-kfd: cannot adopt file handle ${d.kh} as fd ${d.fd}: ${e}`);
				}
				return;
			}
			if (d.path != null) {
				// a file of the parent's file system, reopened by path
				try {
					if (FS.streams[d.fd]) FS.close(FS.streams[d.fd]);
					const s = FS.open(d.path, d.flags);
					if (s.fd !== d.fd) {
						FS.dupStream(s, d.fd);
						FS.close(s);
					}
					if (d.pos) FS.streams[d.fd].position = d.pos;
				} catch (e) {
					err(`vibeos-kfd: cannot reopen ${d.path} as fd ${d.fd}: ${e}`);
				}
				return;
			}
			VKFS.create(d.fd, d.id, d.kind, d.flags, d.index);
		});
		// what execve () and spawn pass on
		VKFS.inheritable = ()=>{
			const list = [];
			FS.streams.forEach((s, fd)=>{
				if (!s || (s.cloexec ?? ((s.flags & 0o2000000) !== 0))) return;
				if (s.vk) list.push({ fd, id: s.vk.id, flags: s.flags });
				else if (s.kh) {
					VKFILES.unlocal(s.kh);
					list.push({ fd, kh: s.kh, flags: s.flags });
				}
			});
			return list;
		};
		VKFS.ignored = ()=>[];
	},

	vibeos_kfd_js_id__deps: ['$VKFS'],
	vibeos_kfd_js_id__proxy: 'sync',
	vibeos_kfd_js_id: (fd, info) => {
		const s = FS.streams[fd];
		if (!s || !s.vk) return 0;
		HEAP32[info >> 2] = s.vk.kind;
		HEAP32[(info >> 2) + 1] = s.flags;
		return s.vk.id;
	},

	vibeos_kfd_js_create__deps: ['$VKFS'],
	vibeos_kfd_js_create__proxy: 'sync',
	vibeos_kfd_js_create: (id, kind, flags, index) => {
		try {
			return VKFS.create(-1, id, kind, flags, index).fd;
		} catch (e) {
			return -(e.errno || 33);
		}
	},

	vibeos_kfd_js_cloexec__deps: ['$VKFS'],
	vibeos_kfd_js_cloexec__proxy: 'sync',
	vibeos_kfd_js_cloexec: (fd, set) => {
		const s = FS.streams[fd];
		if (!s) return -8;
		if (set < 0) return (s.cloexec ?? ((s.flags & 0o2000000) !== 0)) ? 1 : 0;
		s.cloexec = !!set;
		return 0;
	},

	// [fd, kind (1 kernel, 2 file by path, 3 local), id, flags | cloexec << 30]
	vibeos_kfd_js_snapshot__deps: ['$VKFS'],
	vibeos_kfd_js_snapshot__proxy: 'sync',
	vibeos_kfd_js_snapshot: (out, max) => {
		let n = 0;
		FS.streams.forEach((s, fd)=>{
			if (!s || n >= max) return;
			const cloexec = (s.cloexec ?? ((s.flags & 0o2000000) !== 0)) ? 1 : 0;
			let kind = 3;
			let id = 0;
			if (s.vk) {
				kind = 1;
				id = s.vk.id;
			} else if (s.node && s.node.rdev === FS.makedev(5, 0)) {
				// Emscripten's own standard output (its console, opened at
				// start-up as /dev/tty before this file made /dev/tty the
				// controlling terminal). Reopened by that path in the next
				// program it would be the controlling terminal, ENXIO for a
				// program without one, and fd 1 would be lost; left here,
				// the next program keeps its own console standard output,
				// which writes to the same session log.
				kind = 3;
			} else if (s.node && s.path && (FS.isFile(s.node.mode) || FS.isChrdev(s.node.mode))) {
				kind = 2;
			}
			const at = (out >> 2) + n * 4;
			HEAP32[at] = fd;
			HEAP32[at + 1] = kind;
			HEAP32[at + 2] = id;
			HEAP32[at + 3] = (s.flags & ~0o2000000 & 0x3fffffff) | (cloexec << 30);
			n++;
		});
		return n;
	},

	vibeos_kfd_js_path__deps: ['$VKFS', '$VKFILES'],
	vibeos_kfd_js_path__proxy: 'sync',
	vibeos_kfd_js_path: (fd, buf, cap, pos, flags, kh) => {
		const s = FS.streams[fd];
		if (!s || !s.path) return 0;
		// the spawned process gets the handle and its offset from the server
		if (s.kh) VKFILES.unlocal(s.kh);
		stringToUTF8(s.path, buf, cap);
		HEAPF64[pos >> 3] = s.position || 0;
		HEAP32[flags >> 2] = s.flags;
		HEAP32[kh >> 2] = s.kh || 0;
		return 1;
	},
	vibeos_kfd_js_block_ioctl__proxy: 'sync',
	vibeos_kfd_js_block_ioctl__deps: ['$FS','$VKFILES'],
	vibeos_kfd_js_block_ioctl: function (fd,req,arg) {
		const s=FS.getStream(fd);
		if(!s?.kh || (s.node.mode&0o170000)!==0o060000)return -52;
		const range=req===0x1277||req===0x127f;
		const n=range?16:((req>>>0)===0x80081272||(req>>>0)===0x80041272?8:4);
		if(!arg||arg<0||arg+n>HEAPU8.length)return -21;
		const r=VKFILES.call(VKFILES.OP.IOCTL,s.kh,req>>>0,{},range?HEAPU8.slice(arg,arg+16):null,range?0:8);
		if(r.value>=0&&!range&&r.bytes?.length)HEAPU8.set(r.bytes,arg);
		return r.value;
	},
	vibeos_kfd_js_shared_sync__proxy: 'sync',
	vibeos_kfd_js_shared_sync__deps: ['$FS','$VKFILES'],
	vibeos_kfd_js_shared_sync: function (fd) {
		const s=FS.getStream(fd);
		if(!s?.kh)return -52;
		return VKFILES.call(VKFILES.OP.FSYNC,s.kh,0,{},null,0).value;
	},
	vibeos_kfd_js_allocate__proxy: 'sync',
	vibeos_kfd_js_allocate__deps: ['$FS','$VKFILES'],
	vibeos_kfd_js_allocate: function (fd,mode,offset,length) {
		const s=FS.getStream(fd);
		if(!s?.kh)return -52;
		return VKFILES.call(VKFILES.OP.FALLOCATE,s.kh,0,{mode,offset,length},null,0).value;
	},

});
