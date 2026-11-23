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

self.onmessage = (e)=>{
	const { script, factory, pid, ppid, pgid, sid, argv, env, cwd, kfs, rootfs, fds, sigign } = e.data;
	self.onmessage = null;
	importScripts(script);

	let nextIceId = 0;
	let mod = null;
	let exited = false;
	const post = (msg, transfer)=>postMessage(msg, transfer || []);

	const vibeosProc = {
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
		inbox(ptr, cap, memory) {
			post({ type: 'inbox', ptr, cap, memory });
		},
		spawn(req) {
			post({ type: 'spawn', ...req });
		},
		kill(token, target, signal) {
			post({ type: 'kill', token, target, signal });
		},
		// a kernel request (read, write, ioctl, open, session, vfork, exec)
		k(msg) {
			post({ type: 'k', ...msg }, msg.bytes ? [msg.bytes.buffer] : []);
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
			post({ type: 'ice-listen', path, fd });
			return 0;
		},
		unlisten(path) {
			post({ type: 'ice-unlisten', path });
		},
		connect(path, fd) {
			// ids are unique across processes: pid in the high bits
			const id = pid * 65536 + (++nextIceId & 0xffff);
			post({ type: 'ice-connect', id, path, fd });
			return id;
		},
		accepted(id, fd) {
			post({ type: 'ice-accepted', id, fd });
		},
		send(id, bytes) {
			post({ type: 'ice-send', id, bytes }, [bytes.buffer]);
		},
		close(id) {
			post({ type: 'ice-close', id });
		}
	};

	// gdbus-wasm-transport.c (wasm/xfce/dbus-wasm): the page joins the
	// connection to the bus; incoming bytes come back through the inbox
	const dbusWasm = {
		connect(bus, id, fd) {
			post({ type: 'dbus-connect', bus, id, fd });
			return 0;
		},
		output(id, bytes) {
			post({ type: 'dbus-output', id, bytes }, [bytes.buffer]);
		},
		eof(id) {
			post({ type: 'dbus-eof', id });
		}
	};

	// broadway-wasm-host.c in the CLIENT role (GTK programs only)
	const broadwayHost = {
		open(stream, ring, cap, bell, memory) {
			post({ type: 'open', stream, ring, cap, bell, memory });
		},
		send(stream, bytes) {
			post({ type: 'data', stream, bytes }, [bytes.buffer]);
		},
		shmPublish(name, ptr, size) {
			post({ type: 'shm', name, ptr, size });
		},
		shmForget(name) {
			post({ type: 'shmforget', name });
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
		if(res < 0)post({ type: 'output', fd: 2, text: `vibeos-proc: FAIL deliver to display stream ${msg.stream}: ${res}` });
	};
	self.onmessage = (event)=>{
		const msg = event.data;
		if(msg && msg.type === 'deliver')deliver(msg);
	};

	// the root file system: directories, files as views into the shared
	// buffer (copied on the first write), symbolic links
	const populate = (FS)=>{
		const bytes = new Uint8Array(rootfs.buffer);
		let shared = null;
		const unshare = (node)=>{
			if(!node.vibeosShared)return;
			node.vibeosShared = false;
			node.contents = node.contents.slice(0, node.usedBytes);
		};
		rootfs.index.dirs.forEach(([path, mode])=>{
			try {
				FS.mkdir(path, mode);
			} catch (err) {
				// it exists (/tmp, /dev, /home)
			}
		});
		rootfs.index.files.forEach(([path, mode, start, end])=>{
			const node = FS.create(path, mode);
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
		});
		rootfs.index.links.forEach(([path, target])=>{
			try {
				FS.symlink(target, path);
			} catch (err) {
				post({ type: 'output', fd: 2, text: `vibeos-proc: cannot link ${path}: ${err}` });
			}
		});
	};
	const underKfs = (path)=>kfs != null && kfs.mounts.some(([root])=>path === root || path.startsWith(`${root}/`));

	const finish = (code)=>{
		if(exited)return;
		exited = true;
		post({ type: 'proc-exit', code });
	};

	const line = (fd)=>(text)=>post({ type: 'output', fd, text });

	self[factory]({
		arguments: argv.slice(1),
		thisProgram: argv[0],
		mainScriptUrlOrBlob: script,
		vibeosProc,
		iceWasm,
		dbusWasm,
		broadwayHost,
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
			if(rootfs)populate(m.FS);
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
			post({ type: 'output', fd: 2, text: `vibeos-proc: abort ${what}` });
			finish(134);
		}
	}).then(
		// the runtime is up (and, for a -sPROXY_TO_PTHREAD program, main ()
		// is running on its pthread); every program links -sEXIT_RUNTIME, so
		// the end of main () arrives as onExit
		()=>pendingDeliver.splice(0).forEach(deliver),
		(err)=>{
			post({ type: 'output', fd: 2, text: `vibeos-proc: ${err && err.stack ? err.stack : err}` });
			finish(err && typeof err.status === 'number' ? err.status : 1);
		}
	);
};
