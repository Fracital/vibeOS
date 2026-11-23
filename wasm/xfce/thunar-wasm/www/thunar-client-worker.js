// vibeOS: one XFCE program per Web Worker, like one process, for modules
// linked with -sPROXY_TO_PTHREAD (xfce4-panel).
//
// This is wasm/xfce/broadway-wasm/www/xfce-client-worker.js with one
// addition for the Thunar page: an 'fs' request ({ type: 'fs', id, op,
// path, to }) that lets the page look at this process's file system (the
// module's MEMFS, which lives on this worker's own thread; the program's
// syscalls are proxied here) and answers { type: 'fs-result', id, result }
// or { type: 'fs-result', id, error }. ops: 'list' (names in a directory),
// 'stat' (mode, size, mtime), 'read' (text), 'write' (text, the 'data'
// field), 'rename' (to 'to') and 'mkdir': what a second process on the same
// machine would do, used to check what Thunar changed and to make an
// external change that Thunar must not see without a reload. The program
// itself is not touched.
//
// main () and gtk_main () run on a pthread, so this worker's own thread
// stays free to move bytes between the module and the page:
//
//  Broadway  every stream the module opens (GDK's display connection,
//            libxfce4windowing's manager connection) is announced with
//            'open' and its bytes leave as 'data'; the page answers with
//            'deliver', which broadway_wasm_client_deliver () writes into
//            that stream's pipe, so GLib's blocking poll wakes as for a
//            socket.
//  D-Bus     gdbus-wasm-transport.c asks Module.dbusWasm.connect () for a
//            connection; this worker makes a MessageChannel, keeps one port
//            and hands the other to the page, which gives it to the bus
//            module (the same port protocol as dbus-wasm-host.mjs: raw
//            D-Bus stream bytes as ArrayBuffers, then 'eof').
//
// Start message: { script, factory, args, env, name, mkdirs }. The worker posts
// 'exit' with the exit code when the program's runtime exits.
//
// Emscripten starts each pthread worker from this worker's own URL (its
// _scriptName is self.location.href), named 'em-pthread', so the page creates
// this worker as xfce-client-worker.js?script=<module>.js: a pthread worker
// imports that module script, whose MODULARIZE tail runs the pthread runtime.
'use strict';

const pthreadScript = new URLSearchParams(self.location.search).get('script');
if(self.name === 'em-pthread') {
	if(!pthreadScript)throw new Error('xfce-client-worker.js: pthread worker without ?script=');
	importScripts(pthreadScript);
} else {
	clientWorker();
}

function clientWorker() {
	let mod = null;
	const pending = [];
	const bridges = new Map();

	function log(text) {
		postMessage({ type: 'log', text });
	}

	function toHeap(bytes) {
		const ptr = mod._malloc(bytes.length || 1);
		mod.HEAPU8.set(bytes, ptr);
		return ptr;
	}

	function deliver(msg) {
		if(msg.eof) {
			mod._broadway_wasm_client_deliver(msg.stream, 0, 0);
			return;
		}
		const bytes = new Uint8Array(msg.bytes);
		const ptr = toHeap(bytes);
		const res = mod._broadway_wasm_client_deliver(msg.stream, ptr, bytes.length);
		mod._free(ptr);
		if(res < 0)log(`vibeos-host: FAIL deliver to stream ${msg.stream}: ${res}`);
	}

	function closeBridgeInput(bridge) {
		if(bridge.inDone)return;
		bridge.inDone = true;
		if(!mod.exited)mod._gdbus_wasm_fd_close(bridge.inFd);
	}

	const dbusWasm = {
		connect(bus, id, inFd) {
			const channel = new MessageChannel();
			const bridge = { port: channel.port1, inFd, inDone: false, outDone: false };
			bridges.set(id, bridge);
			bridge.port.onmessage = (event)=>{
				if(bridge.inDone || mod.exited)return;
				if(event.data === 'eof') {
					closeBridgeInput(bridge);
					return;
				}
				const bytes = new Uint8Array(event.data);
				const ptr = toHeap(bytes);
				const rc = mod._gdbus_wasm_fd_write(bridge.inFd, ptr, bytes.length);
				mod._free(ptr);
				if(rc < 0)closeBridgeInput(bridge);
			};
			postMessage({ type: 'dbus-connect', bus, port: channel.port2 }, [channel.port2]);
			return 0;
		},
		output(id, bytes) {
			const bridge = bridges.get(id);
			if(bridge && !bridge.outDone)bridge.port.postMessage(bytes.buffer, [bytes.buffer]);
		},
		eof(id) {
			const bridge = bridges.get(id);
			if(!bridge || bridge.outDone)return;
			bridge.outDone = true;
			bridge.port.postMessage('eof');
		}
	};

	const broadwayHost = {
		open(stream, ring, cap, bell, memory) {
			postMessage({ type: 'open', stream, ring, cap, bell, memory });
		},
		send(stream, bytes) {
			postMessage({ type: 'data', stream, bytes }, [bytes.buffer]);
		},
		shmPublish(name, ptr, size) {
			postMessage({ type: 'shm', name, ptr, size });
		},
		shmForget(name) {
			postMessage({ type: 'shmforget', name });
		}
	};

	function start(msg) {
		if(pthreadScript && msg.script !== pthreadScript)throw new Error(`xfce-client-worker.js: started for ${pthreadScript}, asked for ${msg.script}`);
		importScripts(msg.script);
		const factory = self[msg.factory];
		mod = {
			arguments: msg.args || [],
			thisProgram: msg.name || 'program',
			// pthread workers must load the module, not this file
			mainScriptUrlOrBlob: msg.script,
			broadwayHost,
			dbusWasm,
			exited: false,
			preRun: [(m)=>{
				Object.assign(m.ENV, msg.env || {});
				// directories a session creates before the program starts
				// (xdg-user-dirs-update); Emscripten's file packager keeps
				// only directories that contain files
				(msg.mkdirs || []).forEach((dir)=>m.FS.mkdirTree(dir));
			}],
			print: (text)=>log(text),
			printErr: (text)=>log(`stderr: ${text}`),
			onAbort: (what)=>log(`vibeos-host: FAIL abort ${what}`),
			onExit: (code)=>{
				mod.exited = true;
				bridges.forEach((bridge)=>{
					if(!bridge.outDone)bridge.port.postMessage('eof');
					bridge.port.close();
				});
				bridges.clear();
				postMessage({ type: 'exit', code });
			}
		};
		factory(mod).then(()=>{
			pending.splice(0).forEach(deliver);
		}, (err)=>log(`vibeos-host: FAIL ${msg.name} ${err && err.stack ? err.stack : err}`));
	}

	function fsRequest(msg) {
		const FS = mod.FS;
		switch(msg.op) {
		case 'list':
			return FS.readdir(msg.path).filter((n)=>n !== '.' && n !== '..').sort();
		case 'stat': {
			const st = FS.stat(msg.path);
			return { mode: st.mode, size: st.size, mtime: st.mtime instanceof Date ? st.mtime.getTime() : st.mtime, dir: FS.isDir(st.mode) };
		}
		case 'read':
			return FS.readFile(msg.path, { encoding: 'utf8' });
		case 'write':
			FS.writeFile(msg.path, msg.data);
			return true;
		case 'rename':
			FS.rename(msg.path, msg.to);
			return true;
		case 'mkdir':
			FS.mkdir(msg.path);
			return true;
		default:
			throw new Error(`unknown fs op ${msg.op}`);
		}
	}

	self.onmessage = (e)=>{
		const msg = e.data;
		if(msg.type === 'fs') {
			try {
				if(mod == null || mod.FS == null)throw new Error('the module is not running');
				postMessage({ type: 'fs-result', id: msg.id, result: fsRequest(msg) });
			} catch (err) {
				postMessage({ type: 'fs-result', id: msg.id, error: String(err && err.message ? err.message : err) });
			}
			return;
		}
		if(msg.type === 'deliver') {
			// the runtime is up before any stream opens; queue just in case
			if(mod == null || mod._broadway_wasm_client_deliver == null)pending.push(msg);
			else deliver(msg);
			return;
		}
		if(mod == null)start(msg);
	};
}
