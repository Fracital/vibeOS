// vibeOS process runtime, worker side: one wasm program per Web Worker,
// like one process. Started by proc-kernel.mjs with the program's
// Emscripten script (MODULARIZE, classic), its argv, environment, working
// directory, process group and session, inherited descriptors and ignored
// signals, the kernel's shared file system (mounted by vibeos-kfd.js) and
// the read-only root file system.
//
// The C side (wasm/xfce/session-wasm/proc/vibeos-proc.c) registers an inbox
// ring in this module's shared memory; everything the page sends to this
// process goes there, because main () may sleep for minutes (gtk_main ())
// and this worker's own event loop then never runs. Everything this process
// sends leaves through postMessage, which works from inside a running wasm
// call. Calls come from the module's main runtime thread (Emscripten proxies
// them there with MAIN_THREAD_EM_ASM); kernel requests are 'k' messages
// (vibeos_k_call () in vibeos-proc.c).
//
// The root file system: when the kernel has one (a runtime whose programs
// have no data package of their own), its bytes are one SharedArrayBuffer
// for every process. The files of this module's MEMFS are views into it,
// so no process copies them; a process that writes such a file gets a copy
// of its own first (copy on write), and other processes never see it.
//
// GTK programs link the Broadway host in its CLIENT role and run main () on
// a pthread (-sPROXY_TO_PTHREAD), so this worker's thread stays free: their
// display streams use the message names of broadway-split.js ('open',
// 'data', 'shm', 'shmforget'), and bytes from broadwayd come back as
// 'deliver' messages that broadway_wasm_client_deliver () writes into the
// stream's pipe. The process exit is 'proc-exit' for the kernel, which then
// lets the display close the process's streams.
'use strict';

// Reserve packed entries in eager MEMFS insertion order, but allocate file and
// link nodes (including the view of the shared bytes) only on first lookup.
// Directories remain real MEMFS nodes, including for the shared mount setup.
function populatePackedRoot(FS, rootfs, linkError) {
	const bytes = new Uint8Array(rootfs.buffer);
	const parents = new Map();
	let shared = null;
	const unshare = (node)=>{
		if(!node.vibeosShared)return;
		node.vibeosShared = false;
		node.contents = node.contents.slice(0, node.usedBytes);
	};
	const fileData = (node, start, end)=>{
		if(shared == null) {
			const base = node.stream_ops;
			shared = {
				...base,
				write(stream, ...rest) {
					unshare(stream.node);
					return base.write(stream, ...rest);
				},
				msync(stream, ...rest) {
					unshare(stream.node);
					return base.msync(stream, ...rest);
				}
			};
		}
		node.contents = bytes.subarray(start, end);
		node.usedBytes = end - start;
		node.vibeosShared = true;
		node.stream_ops = shared;
	};
	rootfs.index.dirs.forEach(([path, mode])=>{
		try {
			FS.mkdir(path, mode);
		} catch (err) {
			// it exists (/tmp, /dev, /home)
		}
	});
	const reserve = (path, mode, start, end, target)=>{
		const slash = path.lastIndexOf('/');
		const dir = path.slice(0, slash) || '/';
		const name = path.slice(slash + 1);
		let state = parents.get(dir);
		if(!state) {
			const parent = FS.lookupPath(path, { parent: true }).node;
			const base = parent.node_ops;
			const pending = new Map();
			state = { parent, pending };
			parents.set(dir, state);
			// All Emscripten MEMFS lookups first consult the inode hash.
			// A reserved entry has a directory key but no hash node yet.
			parent.node_ops = {
				...base,
				lookup(node, key) {
					const entry = pending.get(key);
					if(!entry)return base.lookup(node, key);
					const { id, time, mode, start, end, target } = entry;
					const next = FS.nextInode;
					const { atime, mtime, ctime } = node;
					try {
						// MEMFS.createNode inserts into the hash using this id.
						// Reserve ids at boot so even reverse lookup order and
						// later creates have exactly the eager inode numbers.
						FS.nextInode = id;
						const child = target === undefined
							? base.mknod(node, key, (mode & 0o7777) | 0o100000, 0)
							: base.symlink(node, key, target);
						if(target === undefined)fileData(child, start, end);
						child.atime = child.mtime = child.ctime = time;
						pending.delete(key);
						return child;
					} finally {
						FS.nextInode = next;
						Object.assign(node, { atime, mtime, ctime });
					}
				}
			};
		}
		const { parent, pending } = state;
		// Preserve the normal FS error for duplicate/invalid names. The
		// ordinary lookup path materializes an earlier reservation if needed.
		if(!name || name === '.' || name === '..' || name === '__proto__' ||
			Object.prototype.hasOwnProperty.call(parent.contents, name)) {
			if(target === undefined)fileData(FS.create(path, mode), start, end);
			else FS.symlink(target, path);
			return;
		}
		const time = Date.now();
		pending.set(name, { id: FS.nextInode++, time, mode, start, end, target });
		// Keep the actual insertion order (including numeric keys), and let
		// MEMFS readdir and nonempty directory checks see pending children.
		// Rename/unlink/mknod go through FS.lookupNode/mayCreate first.
		parent.contents[name] = null;
		parent.atime = parent.mtime = parent.ctime = time;
	};
	rootfs.index.files.forEach(([path, mode, start, end])=>reserve(path, mode, start, end));
	rootfs.index.links.forEach(([path, target])=>{
		try {
			reserve(path, 0, 0, 0, target);
		} catch (err) {
			linkError(path, err);
		}
	});
}

self.onmessage = (e)=>{
	const { script, factory, pid, ppid, pgid, sid, argv, env, cwd, kfs, rootfs, fds, sigign, pthreadUrl, displayPort, kernelPort, systemBusFds, counters } = e.data;
	self.onmessage = null;
	// The kernel's request/reply stream is independent of the display and
	// page clipboard. Old launchers omit the port and use the page relay.
	const post = (msg, transfer)=>postMessage(msg, transfer || []);
	const kernelPost = (msg, transfer)=>kernelPort ? kernelPort.postMessage(msg, transfer || []) : post(msg, transfer);
	// the page makes this program's pthread Workers (pthread-port.js): a
	// Worker made here can block forever in Firefox under load
	let pthreadError = null;
	if(pthreadUrl) {
		importScripts(pthreadUrl);
		pthreadError = self.vibeosPageThreads(kernelPost);
	}
	importScripts(script);

	let nextIceId = 0;
	let mod = null;
	let exited = false;
	const displayPost = (msg, transfer)=>displayPort ? displayPort.postMessage(msg, transfer || []) : post(msg, transfer);

	const vibeosProc = {
		...(counters?{counters:true}:{}),
		pid,
		ppid,
		pgid,
		sid,
		fds: fds || [],
		sigign: sigign || [],
		// the shared file system and the working directory in it, for
		// vibeos-kfd.js once the runtime is up
		kfs: kfs || null,
		cwd: null,
		inbox(ptr, cap, memory, heapMax, cpuPtr, livePtr, liveCount) {
			kernelPost({ type: 'inbox', ptr, cap, memory, heapMax, cpuPtr, ...(counters&&livePtr?{livePtr,liveCount}:{}) });
		},
		spawn(req) {
			kernelPost({ type: 'spawn', ...req });
		},
		kill(token, target, signal) {
			kernelPost({ type: 'kill', token, target, signal });
		},
		// a kernel request (read, write, ioctl, open, session, vfork, exec)
		k(msg) {
			kernelPost({ type: 'k', ...msg }, msg.bytes ? [msg.bytes.buffer] : []);
		},
		// vibeos-proc.c's exit () wrapper: exit () is the end of the process
		// whatever its other threads are doing, also when Emscripten keeps
		// the runtime alive and skips onExit. atexit () handlers and stdio
		// flushing still run on the calling thread, so the report waits a
		// moment for them; a normal runtime exit (onExit) reports first.
		exiting(code) {
			setTimeout(()=>finish(code), 50);
		}
	};

	// Xtranswasm.c: listeners and connections to other processes
	const iceWasm = {
		listen(path, fd) {
			kernelPost({ type: 'ice-listen', path, fd });
			return 0;
		},
		unlisten(path) {
			kernelPost({ type: 'ice-unlisten', path });
		},
		connect(path, fd) {
			// ids are unique across processes: pid in the high bits
			const id = pid * 65536 + (++nextIceId & 0xffff);
			kernelPost({ type: 'ice-connect', id, path, fd });
			return id;
		},
		accepted(id, fd) {
			kernelPost({ type: 'ice-accepted', id, fd });
		},
		send(id, bytes) {
			kernelPost({ type: 'ice-send', id, bytes }, [bytes.buffer]);
		},
		close(id) {
			kernelPost({ type: 'ice-close', id });
		}
	};

	// gdbus-wasm-transport.c (wasm/xfce/dbus-wasm): the page joins the
	// connection to the bus and answers with one of
	//  - dbus-port: a MessagePort straight to the bus Worker. This thread
	//    sends the connection's bytes on it and writes what arrives into fd
	//    (the transport's read pipe), so nothing passes through the page.
	//  - dbus-relay: the bus is on the page; bytes go to the page as
	//    dbus-output and come back through the inbox.
	// Bytes the transport sends before the answer wait here, in order.
	const dbusConns = new Map();
	const dbusSend = (conn, item)=>{
		if(conn.mode === 'port') {
			if(item === 'eof')conn.port.postMessage('eof');
			else conn.port.postMessage(item.buffer, [item.buffer]);
		} else if(item === 'eof') {
			kernelPost({ type: 'dbus-eof', id: conn.id });
		} else {
			kernelPost({ type: 'dbus-output', id: conn.id, bytes: item }, [item.buffer]);
		}
	};
	const dbusInputDone = (conn)=>{
		if(conn.inDone)return;
		conn.inDone = true;
		if(mod && !exited)mod._gdbus_wasm_fd_close(conn.fd);
	};
	const dbusAnswer = (msg)=>{
		const conn = dbusConns.get(msg.id);
		if(conn == null || conn.mode != null)return;
		if(msg.type === 'dbus-port') {
			conn.mode = 'port';
			conn.port = msg.port;
			conn.port.onmessage = ({ data })=>{
				if(conn.inDone || exited || mod == null)return;
				if(data === 'eof') {
					dbusInputDone(conn);
					return;
				}
				const bytes = new Uint8Array(data);
				const ptr = mod._malloc(bytes.length);
				mod.HEAPU8.set(bytes, ptr);
				const rc = mod._gdbus_wasm_fd_write(conn.fd, ptr, bytes.length);
				mod._free(ptr);
				if(rc < 0)dbusInputDone(conn);
			};
		} else {
			conn.mode = 'relay';
		}
		conn.queue.splice(0).forEach((item)=>dbusSend(conn, item));
	};
	const dbusWasm = {
		connect(bus, id, fd) {
			dbusConns.set(id, { id, fd, bus, mode: null, port: null, queue: [], inDone: false });
			kernelPost({ type: 'dbus-connect', bus, id, fd });
			return 0;
		},
		output(id, bytes) {
			const conn = dbusConns.get(id);
			if(conn == null||conn.outDone)return;
			if(conn.mode == null)conn.queue.push(bytes);
			else dbusSend(conn, bytes);
		},
		eof(id) {
			const conn = dbusConns.get(id);
			if(conn == null||conn.outDone)return;
			if(conn.bus==='system')conn.outDone=true;
			if(conn.mode == null)conn.queue.push('eof');
			else dbusSend(conn, 'eof');
		}
	};

	// GDBus calls this synchronously on the process runtime thread, with
	// the actual local GUnixFDList still open. The existing VKFILES bridge
	// owns the offset/cache and maps descriptors to guest open descriptions.
	if(systemBusFds)dbusWasm.outputWithFds=(id,bytes,fds)=>{
		const conn=dbusConns.get(id);
		if(conn?.bus!=='system'||conn.mode!=='relay'||conn.inDone||conn.outDone||!mod?.vibeosFiles?.unlocal||
			!Array.isArray(fds)||!fds.length||fds.length>16)return -1;
		try{
			const handles=fds.map(fd=>{
				if(!Number.isSafeInteger(fd)||fd<0)throw Error('Invalid local FD');
				const stream=mod.FS.streams[fd];
				if(!stream||!Number.isSafeInteger(stream.kh)||stream.kh<=0||(stream.node.mode&0o170000)!==0o100000)
					throw Error('FD is not a shared regular guest file');
				return stream.kh;
			});
			for(const handle of new Set(handles))mod.vibeosFiles.unlocal(handle);
			const ack=new SharedArrayBuffer(4),state=new Int32Array(ack);
			kernelPost({type:'dbus-output-with-fds',id,bytes,handles,ack},[bytes.buffer]);
			Atomics.wait(state,0,0,25000);
			// If the kernel is committing the already-retained frame, allow
			// the synchronous post to finish. Otherwise cancel a late mint.
			if(Atomics.compareExchange(state,0,0,-2)===0)return -1;
			if(Atomics.load(state,0)===1)Atomics.wait(state,0,1,25000);
			return Atomics.load(state,0)===2?0:-1;
		}catch(error){return -1;}
	};

	// broadway-wasm-host.c in the CLIENT role (GTK programs only)
	const broadwayHost = {
		open(stream, ring, cap, bell, memory) {
			displayPost({ type: 'open', stream, ring, cap, bell, memory });
		},
		send(stream, bytes) {
			displayPost({ type: 'data', stream, bytes }, [bytes.buffer]);
		},
		shmPublish(name, ptr, size) {
			displayPost({ type: 'shm', name, ptr, size });
		},
		shmForget(name) {
			displayPost({ type: 'shmforget', name });
		},
		selection(message) {
			// The selection service is on the page, not in the display worker.
			post(message, message.data?.bytes ? [message.data.bytes.buffer] : []);
		}
	};
	// xfce4-panel's libxfce4windowing Broadway backend subscribes to the
	// HTML windows of the parent desktop. The page owns the real bridge;
	// this worker only serializes its updates and actions.
	const nativeShellIcons = new Map();
	const cString = (text)=>{
		const bytes = new TextEncoder().encode(String(text ?? '') + '\0');
		const ptr = mod._malloc(bytes.length);
		mod.HEAPU8.set(bytes, ptr);
		return ptr;
	};
	const nativeShell = {
		subscribe() {
			kernelPost({ type: 'native-shell-subscribe' });
		},
		unsubscribe() {
			nativeShellIcons.clear();
			kernelPost({ type: 'native-shell-unsubscribe' });
		},
		action(id, action, x, y, width, height) {
			kernelPost({ type: 'native-shell-action', id, action, x, y, width, height });
		},
		update(windows) {
			if(mod == null || typeof mod._vibeos_native_shell_begin !== 'function')return;
			mod._vibeos_native_shell_begin();
			for(const win of windows) {
				const id = cString(win.id);
				const appId = cString(win.appId);
				const title = cString(win.title);
				mod._vibeos_native_shell_window(id, appId, title, win.x, win.y, win.width, win.height,
					!!win.minimized, !!win.maximized, !!win.active, !!win.workspaceHidden);
				mod._free(id);
				mod._free(appId);
				mod._free(title);
				if(win.icon && nativeShellIcons.get(win.id) !== win.icon) {
					nativeShellIcons.set(win.id, win.icon);
					nativeShell.icon(win.id, win.icon);
				}
			}
			mod._vibeos_native_shell_end();
		},
		async icon(id, url) {
			try {
				const response = await fetch(url);
				if(!response.ok)throw new Error(`HTTP ${response.status}`);
				const bitmap = await createImageBitmap(await response.blob());
				const scale = Math.min(1, 64 / bitmap.width, 64 / bitmap.height);
				const width = Math.max(1, Math.round(bitmap.width * scale));
				const height = Math.max(1, Math.round(bitmap.height * scale));
				const canvas = new OffscreenCanvas(width, height);
				const context = canvas.getContext('2d');
				context.drawImage(bitmap, 0, 0, width, height);
				bitmap.close();
				const rgba = context.getImageData(0, 0, width, height).data;
				if(mod == null || nativeShellIcons.get(id) !== url)return;
				const name = cString(id);
				const ptr = mod._malloc(rgba.length);
				mod.HEAPU8.set(rgba, ptr);
				mod._vibeos_native_shell_icon(name, width, height, ptr);
				mod._free(name);
				mod._free(ptr);
			} catch {
				// an unavailable icon leaves the normal Xfw fallback in place
				if(nativeShellIcons.get(id) === url)nativeShellIcons.delete(id);
			}
		}
	};
	const selectionDeliver = (message)=>{
		if(exited || !mod?._broadway_wasm_selection_deliver)return;
		const data = message.data;
		const bytes = data?.atoms
			? new TextEncoder().encode(data.atoms.map((atom)=>atom + '\0').join(''))
			: new Uint8Array(data?.bytes || []);
		const pointers = [];
		const str = (value)=>{
			if(value == null)return 0;
			const ptr = cString(value);
			pointers.push(ptr);
			return ptr;
		};
		const ptr = mod._malloc(bytes.length || 1);
		try {
			mod.HEAPU8.set(bytes, ptr);
			mod._broadway_wasm_selection_deliver(str(message.type), str(message.selection),
				message.owner || 0, message.request || 0, str(message.target), str(data?.type),
				data?.format || 0, ptr, bytes.length, data?.atoms ? 1 : 0);
		} finally {
			for(const pointer of pointers)mod._free(pointer);
			mod._free(ptr);
		}
	};
	const pendingDeliver = [];
	const deliver = (msg)=>{
		if(exited || mod == null || mod._broadway_wasm_client_deliver == null) {
			if(!exited)pendingDeliver.push(msg);
			return;
		}
		if(msg.eof) {
			mod._broadway_wasm_client_deliver(msg.stream, 0, 0);
			return;
		}
		const bytes = new Uint8Array(msg.bytes);
		const ptr = mod._malloc(bytes.length || 1);
		mod.HEAPU8.set(bytes, ptr);
		const res = mod._broadway_wasm_client_deliver(msg.stream, ptr, bytes.length);
		mod._free(ptr);
		if(res < 0)kernelPost({ type: 'output', fd: 2, text: `vibeos-proc: FAIL deliver to display stream ${msg.stream}: ${res}` });
	};
	if(displayPort)displayPort.onmessage = ({ data })=>{
		if(data?.type === 'deliver')deliver(data);
	};
	// the compiled module comes from the page (proc-kernel.mjs compiles each
	// wasm file once for every process of it); a program linked without
	// instantiateWasm in INCOMING_MODULE_JS_API never asks and compiles its
	// own, as before
	const wasmUrl = new URL(script.replace(/\.js$/, '.wasm'), self.location.href).href;
	let wasmWaiter = null;
	const instantiateWasm = (imports, receive)=>{
		// Pinned Emscripten 7.0.1 receiveInstance reads instance.exports,
		// then binds the direct main to __main_argc_argv. Linker --wrap=main
		// does not intercept a JS call to that export. Leave proxy-main
		// alone (its pthread entry is already measured) and preserve the
		// exact unmodified exports object for default-off and old factories.
		const received=(instance,module)=>{
			const e=instance.exports;
			if(counters&&typeof e.vibeos_cpu_live_main_enter==='function'&&
				typeof e.vibeos_cpu_live_main_leave==='function'&&
				typeof e.__main_argc_argv==='function'&&typeof e._emscripten_proxy_main!=='function'){
				const main=e.__main_argc_argv;
				return receive({exports:{...e,__main_argc_argv:(...args)=>{
					const owner=e.vibeos_cpu_live_main_enter();
					try{return main(...args);}
					finally{e.vibeos_cpu_live_main_leave(owner);}
				}}},module);
			}
			return receive(instance,module);
		};
		const own = ()=>WebAssembly.instantiateStreaming(fetch(wasmUrl), imports).then((r)=>received(r.instance, r.module));
		wasmWaiter = (msg)=>{
			wasmWaiter = null;
			if(msg.module == null) {
				kernelPost({ type: 'output', fd: 2, text: `vibeos-proc: the page has no compiled ${wasmUrl} (${msg.error}), compiling it here` });
				own();
				return;
			}
			WebAssembly.instantiate(msg.module, imports).then((instance)=>received(instance, msg.module), (err)=>{
				kernelPost({ type: 'output', fd: 2, text: `vibeos-proc: FAIL instantiate ${wasmUrl}: ${err && err.message ? err.message : err}` });
				finish(1);
			});
		};
		kernelPost({ type: 'wasm-module', url: wasmUrl });
		return {};
	};
	const receive = (event)=>{
		const msg = event.data;
		if(msg && msg.type === 'deliver')deliver(msg);
		if(msg && ['selection-request', 'selection-result', 'selection-clear'].includes(msg.type))selectionDeliver(msg);
		if(msg && (msg.type === 'dbus-port' || msg.type === 'dbus-relay'))dbusAnswer(msg);
		if(msg && msg.type === 'native-shell-state')nativeShell.update(msg.windows || []);
		if(msg && msg.type === 'wasm-module' && msg.url === wasmUrl && wasmWaiter)wasmWaiter(msg);
		if(msg && msg.type === 'pthread-error' && pthreadError)pthreadError(msg);
	};
	self.onmessage = receive;
	if(kernelPort)kernelPort.onmessage = receive;

	const underKfs = (path)=>kfs != null && kfs.mounts.some(([root])=>path === root || path.startsWith(`${root}/`));

	const finish = (code)=>{
		if(exited)return;
		exited = true;
		if(displayPort) {
			displayPost({ type: 'exit' });
			displayPort.close();
		}
		kernelPost({ type: 'proc-exit', code });
		kernelPort?.close();
	};

	const line = (fd)=>(text)=>kernelPost({ type: 'output', fd, text });

	self[factory]({
		arguments: argv.slice(1),
		thisProgram: argv[0],
		mainScriptUrlOrBlob: script,
		instantiateWasm,
		vibeosProc,
		iceWasm,
		dbusWasm,
		broadwayHost,
		nativeShell,
		print: line(1),
		printErr: line(2),
		preRun: [(m)=>{
			mod = m;
			// the environment is exactly the one the parent passed; undefined
			// removes Emscripten's defaults (USER, PATH, HOME, ...)
			['USER', 'LOGNAME', 'PATH', 'PWD', 'HOME', 'LANG', '_'].forEach((k)=>{
				m.ENV[k] = undefined;
			});
			Object.assign(m.ENV, env);
			if(rootfs)populatePackedRoot(m.FS, rootfs, (path, err)=>{
				kernelPost({ type: 'output', fd: 2, text: `vibeos-proc: cannot link ${path}: ${err}` });
			});
			// Answer statvfs () for mounted volumes tracked by diskMountManager
			// (such as /, /boot/efi, /mnt/gdrive, and attached disk images) even
			// when the mountpoint lives on MEMFS or is not a VKFILES mount.
			if(typeof m.FS.statfs === 'function') {
				const origStatfs = m.FS.statfs.bind(m.FS);
				m.FS.statfs = (path)=>{
					try {
						const norm = String(path || '/').replace(/\/+/g, '/').replace(/(.+)\/$/, '$1') || '/';
						const raw = m.FS.readFile('/sys/dev/block/statfs', { encoding: 'utf8' });
						const map = JSON.parse(raw);
						if(map && Object.prototype.hasOwnProperty.call(map, norm))return map[norm];
					} catch {
						// fall back to Emscripten / VKFILES statfs
					}
					return origStatfs(path);
				};
			}
			// the shared file system is mounted when the runtime is up
			// (vibeos-kfd.js); a working directory in it is entered then
			if(cwd && underKfs(cwd)) {
				vibeosProc.cwd = cwd;
			} else if(cwd) {
				m.FS.mkdirTree(cwd);
				m.FS.chdir(cwd);
			}
		}],
		onExit: (code)=>finish(code),
		onAbort: (what)=>{
			kernelPost({ type: 'output', fd: 2, text: `vibeos-proc: abort ${what}` });
			finish(134);
		}
	}).then(
		// the runtime is up (and, for a -sPROXY_TO_PTHREAD program, main ()
		// is running on its pthread); every program links -sEXIT_RUNTIME, so
		// the end of main () arrives as onExit
		()=>pendingDeliver.splice(0).forEach(deliver),
		(err)=>{
			kernelPost({ type: 'output', fd: 2, text: `vibeos-proc: ${err && err.stack ? err.stack : err}` });
			finish(err && typeof err.status === 'number' ? err.status : 1);
		}
	);
};
