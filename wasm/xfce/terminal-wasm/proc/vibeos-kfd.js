/* vibeOS process runtime: kernel file descriptors in Emscripten's FS.
 * Linked with --js-library into every program of the terminal runtime
 * (see vibeos-kfd.c and docs/XFCE_TERMINAL_WASM.md).
 *
 * A kernel file descriptor is an FS stream whose stream_ops send read and
 * write to the page kernel through the C side (vibeos_kfd_read (),
 * vibeos_kfd_write ()), and whose poll answers from the readiness the
 * kernel last reported (vibeos_kfd_mask ()). Each kernel endpoint has one
 * node here, the wait queue of poll () and epoll. The device nodes
 * /dev/ptmx, /dev/pts/N and /dev/tty open kernel endpoints.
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

	vibeos_kfd_js_setup__deps: ['$VKFS'],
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

		// descriptors from the parent: [{ fd, id, kind, flags, index }]
		(proc && proc.fds || []).forEach((d)=>{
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
				if (s && s.vk && !s.cloexec) list.push({ fd, id: s.vk.id, flags: s.flags });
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

	vibeos_kfd_js_path__deps: ['$VKFS'],
	vibeos_kfd_js_path__proxy: 'sync',
	vibeos_kfd_js_path: (fd, buf, cap, pos, flags) => {
		const s = FS.streams[fd];
		if (!s || !s.path) return 0;
		stringToUTF8(s.path, buf, cap);
		HEAPF64[pos >> 3] = s.position || 0;
		HEAP32[flags >> 2] = s.flags;
		return 1;
	}
});
