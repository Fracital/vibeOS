// vibeOS process runtime, worker side: one wasm program per Web Worker,
// like one process. Terminal edition: a copy of
// wasm/xfce/session-wasm/www/proc-worker.js that also passes the process's
// group, session, inherited kernel descriptors and ignored signals, and
// carries kernel requests ('k', vibeos_k_call () in vibeos-proc.c). Started by proc-kernel.mjs with the program's
// Emscripten script (MODULARIZE, classic), its argv, environment, working
// directory and the shared home files.
//
// The C side (wasm/xfce/terminal-wasm/proc/vibeos-proc.c) registers an inbox
// ring in this module's shared memory; everything the page sends to this
// process goes there, because main () may sleep for minutes (gtk_main ())
// and this worker's own event loop then never runs. Everything this process
// sends leaves through postMessage, which works from inside a running wasm
// call. Calls come from the module's main runtime thread (Emscripten proxies
// them there with MAIN_THREAD_EM_ASM).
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
	const { script, factory, pid, ppid, pgid, sid, argv, env, cwd, roots, files, fds, sigign } = e.data;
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
		inbox(ptr, cap, memory) {
			post({ type: 'inbox', ptr, cap, memory });
		},
		spawn(req) {
			post({ type: 'spawn', ...req, ...collectShared() });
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
		// the kernel asks for this process's shared files now (a program
		// whose main () runs on a pthread leaves this thread free to answer)
		else if(msg && msg.type === 'collect' && !exited)post({ type: 'shared', ...collectShared() });
	};

	// Files under the shared roots (the home directory and /tmp) that this
	// process created, changed or removed since the last sync. They go to
	// the kernel before every spawn and at exit, so a child sees what its
	// parent wrote (a setup file for iceauth) and later processes see what
	// a finished one wrote (~/.ICEauthority).
	// path -> the bytes this process last handed over or was given. A file
	// counts as changed when its bytes differ: comparing modification times
	// against the last sync cannot tell a file written in the same
	// millisecond as the sync from one left untouched, so a process that
	// only inherited a file (the panel and xfce4-session's verbose log)
	// handed its stale copy back at exit and could overwrite the newer
	// one its writer had published
	const known = new Map();
	const same = (a, b)=>{
		if(a.length !== b.length)return false;
		for(let i = 0; i < a.length; i++)if(a[i] !== b[i])return false;
		return true;
	};
	const collectShared = ()=>{
		const changed = {};
		const removed = [];
		if(mod == null || mod.FS == null)return { changed, removed };
		const FS = mod.FS;
		const walk = (dir)=>{
			let names = [];
			try {
				names = FS.readdir(dir);
			} catch (err) {
				return;
			}
			names.forEach((name)=>{
				if(name === '.' || name === '..')return;
				const path = `${dir}/${name}`;
				let st;
				try {
					st = FS.stat(path);
				} catch (err) {
					return;
				}
				if(FS.isDir(st.mode)) {
					walk(path);
					return;
				}
				if(!FS.isFile(st.mode))return;
				const bytes = FS.readFile(path);
				seen.set(path, bytes);
				if(!known.has(path) || !same(known.get(path), bytes))changed[path] = bytes;
			});
		};
		const seen = new Map();
		roots.forEach(walk);
		known.forEach((bytes, path)=>{
			if(!seen.has(path))removed.push(path);
		});
		known.clear();
		seen.forEach((bytes, path)=>known.set(path, bytes));
		return { changed, removed };
	};

	const finish = (code)=>{
		if(exited)return;
		exited = true;
		post({ type: 'proc-exit', code, ...collectShared() });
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
			Object.entries(files || {}).forEach(([path, bytes])=>{
				m.FS.mkdirTree(path.slice(0, path.lastIndexOf('/')) || '/');
				m.FS.writeFile(path, bytes);
				known.set(path, m.FS.readFile(path));
			});
			roots.forEach((root)=>m.FS.mkdirTree(root));
			if(cwd) {
				m.FS.mkdirTree(cwd);
				m.FS.chdir(cwd);
			}
			// files written from now on count as this process's changes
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
