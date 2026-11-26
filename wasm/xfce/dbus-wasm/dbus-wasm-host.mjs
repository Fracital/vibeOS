// vibeOS wasm D-Bus host: starts Emscripten modules as processes and joins
// their D-Bus connections to the module that runs the bus.
//
// Each module links gdbus-wasm-transport.c. When GLib connects to a
// `wasm:bus=NAME` address and the bus is not in the same module, the C side
// calls Module.dbusWasm.connect(); the router creates a MessageChannel, hands
// one port to the bus module (gdbus_wasm_bus_accept) and the other to the
// client. Port messages are ArrayBuffers holding raw D-Bus stream bytes (SASL
// lines, then messages) or the string 'eof' when that direction has ended.
// Nothing here parses D-Bus: authentication and routing stay in GDBus and
// GDBusDaemon. A module in another Worker can join by speaking the same port
// protocol (see docs/XFCE_DBUS_WASM.md).
//
// Works in Node 24 and in browsers (COOP/COEP isolated, for pthreads).

export class DBusWasmRouter {
	constructor() {
		this.buses = new Map();
		this.waiters = new Map();
	}

	registerBus(name, accept) {
		this.buses.set(name, accept);
		for (const resolve of this.waiters.get(name) ?? []) resolve();
		this.waiters.delete(name);
	}

	unregisterBus(name, accept) {
		if (this.buses.get(name) === accept) this.buses.delete(name);
	}

	whenBus(name) {
		if (this.buses.has(name)) return Promise.resolve();
		return new Promise((resolve) => {
			if (!this.waiters.has(name)) this.waiters.set(name, []);
			this.waiters.get(name).push(resolve);
		});
	}

	// returns the client end of a fresh connection, or null without a bus
	connect(name) {
		const accept = this.buses.get(name);
		if (!accept) return null;
		const channel = new MessageChannel();
		accept(channel.port2);
		return channel.port1;
	}
}

const compiled = new Map();

async function compileOnce(wasmUrl) {
	if (!compiled.has(wasmUrl)) {
		compiled.set(wasmUrl, (async () => {
			if (typeof process !== 'undefined' && process.versions?.node && wasmUrl.startsWith('file:')) {
				const { readFile } = await import('node:fs/promises');
				return WebAssembly.compile(await readFile(new URL(wasmUrl)));
			}
			return WebAssembly.compileStreaming(fetch(wasmUrl));
		})());
	}
	return compiled.get(wasmUrl);
}

// persist: { mount: '/home/xfce/.config', nodeDir: '/abs/host/dir' } in Node
// (NODEFS) or { mount, idb: true } in a browser (IDBFS, synced to IndexedDB).
export function startProcess(factory, options) {
	const { router, name, wasmUrl, args = [], env = {}, persist = null, onLine = null, fdTransport = null } = options;
	const bridges = new Map();
	const lines = [];
	const listeners = new Set();
	let nextAcceptId = 1 << 24;
	let busName = null;
	let busAccept = null;
	let exitResolve;
	let syncTimer = null;
	const exited = new Promise((resolve) => (exitResolve = resolve));
	let mod = null;

	const emit = (stream, text) => {
		const entry = { stream, text };
		lines.push(entry);
		onLine?.(name, stream, text);
		for (const listener of listeners) listener(entry);
	};

	const finishBridge = (id, bridge) => {
		if (!bridge.outDone || !bridge.inDone) return;
		bridge.port.close();
		bridges.delete(id);
	};

	const closeInput = (id, bridge) => {
		if (bridge.inDone) return;
		bridge.inDone = true;
		if (!mod.exited) mod._gdbus_wasm_fd_close(bridge.inFd);
		finishBridge(id, bridge);
	};

	const attach = (id, port, inFd) => {
		const bridge = { port, inFd, inDone: false, outDone: false };
		bridges.set(id, bridge);
		port.onmessage = (event) => {
			if (bridge.inDone || mod.exited) return;
			if (event.data === 'eof') {
				closeInput(id, bridge);
				return;
			}
			const bytes = new Uint8Array(event.data);
			const ptr = mod._malloc(bytes.length);
			mod.HEAPU8.set(bytes, ptr);
			const rc = mod._gdbus_wasm_fd_write(bridge.inFd, ptr, bytes.length);
			mod._free(ptr);
			if (rc < 0) closeInput(id, bridge);
		};
	};

	const dbusWasm = {
		connect(bus, id, inFd) {
			const port = router.connect(bus, bus === 'system' ? { guestIdentity: fdTransport?.identity } : undefined);
			if (!port) return -1;
			attach(id, port, inFd);
			return 0;
		},
		output(id, bytes) {
			const bridge = bridges.get(id);
			if (bridge && !bridge.outDone) bridge.port.postMessage(bytes.buffer, [bytes.buffer]);
		},
		eof(id) {
			const bridge = bridges.get(id);
			if (!bridge || bridge.outDone) return;
			bridge.outDone = true;
			bridge.port.postMessage('eof');
			finishBridge(id, bridge);
		},
		busReady(bus) {
			busName = bus;
			busAccept = (port) => {
				const id = nextAcceptId++;
				const fd = mod.exited ? -1 : mod._gdbus_wasm_bus_accept(id);
				if (fd < 0) {
					port.postMessage('eof');
					port.close();
					return;
				}
				attach(id, port, fd);
			};
			router.registerBus(bus, busAccept);
		},
	};

	// Only a trusted host that supplies a retained-FD exporter exposes this
	// capability to GDBus. The exporter must synchronously retain all
	// descriptions before the GUnixFDList is released.
	if (fdTransport) dbusWasm.outputWithFds = (id, bytes, fds) => {
		const bridge = bridges.get(id);
		if (!bridge || bridge.outDone) return -1;
		try {
			const grants = fdTransport.exportFds(mod, id, fds);
			if (!Array.isArray(grants) || grants.length !== fds.length) return -1;
			bridge.port.postMessage({ bytes: bytes.buffer, grants }, [bytes.buffer]);
			return 0;
		} catch (error) {
			emit('stderr', 'FD export: ' + error.message);
			return -1;
		}
	};

	const syncPersist = () =>
		new Promise((resolve) => {
			if (!persist?.idb) return resolve(null);
			mod.FS.syncfs(false, (error) => resolve(error ?? null));
		});

	mod = {
		arguments: args,
		thisProgram: name,
		dbusWasm,
		exited: false,
		print: (text) => emit('stdout', text),
		printErr: (text) => emit('stderr', text),
		instantiateWasm: (imports, receive) => {
			compileOnce(wasmUrl)
				.then((module) => WebAssembly.instantiate(module, imports).then((instance) => receive(instance, module)))
				.catch((error) => emit('stderr', `instantiate failed: ${error}`));
			return {};
		},
		preRun: [
			() => {
				Object.assign(mod.ENV, env);
				if (!persist) return;
				mod.FS.mkdirTree(persist.mount);
				if (persist.nodeDir) {
					mod.FS.mount(mod.NODEFS, { root: persist.nodeDir }, persist.mount);
				} else if (persist.idb) {
					mod.FS.mount(mod.IDBFS, {}, persist.mount);
					mod.addRunDependency('vibeos-idbfs');
					mod.FS.syncfs(true, (error) => {
						if (error) emit('stderr', `IDBFS load failed: ${error}`);
						mod.removeRunDependency('vibeos-idbfs');
					});
					syncTimer = setInterval(() => syncPersist(), 1000);
				}
			},
		],
		onExit: (code) => {
			mod.exited = true;
			if (syncTimer) clearInterval(syncTimer);
			if (busName) router.unregisterBus(busName, busAccept);
			for (const [id, bridge] of bridges) {
				if (!bridge.outDone) bridge.port.postMessage('eof');
				bridge.port.close();
				bridges.delete(id);
			}
			syncPersist().then((error) => {
				if (error) emit('stderr', `IDBFS save failed: ${error}`);
				exitResolve(code);
			});
		},
	};

	factory(mod).catch((error) => {
		if (!mod.exited) {
			emit('stderr', `module aborted: ${error}`);
			mod.onExit(-1);
		}
	});

	return {
		name,
		lines,
		exited,
		output: () => lines.filter((l) => l.stream === 'stdout').map((l) => l.text),
		// a signal whose default action terminates unwinds with ExitStatus
		raise: (signal) => {
			try {
				return mod._gdbus_wasm_raise(signal);
			} catch (error) {
				if (error?.name !== 'ExitStatus') throw error;
				return 0;
			}
		},
		readFile: (path) => {
			try {
				return mod.FS.readFile(path, { encoding: 'utf8' });
			} catch {
				return null;
			}
		},
		sync: syncPersist,
		// resolves with the first line matching re, or rejects after ms
		waitFor(re, ms = 20000) {
			const found = lines.find((l) => re.test(l.text));
			if (found) return Promise.resolve(found.text);
			return new Promise((resolve, reject) => {
				const timer = setTimeout(() => {
					listeners.delete(listener);
					reject(new Error(`${name}: timed out waiting for ${re}`));
				}, ms);
				const listener = (entry) => {
					if (!re.test(entry.text)) return;
					clearTimeout(timer);
					listeners.delete(listener);
					resolve(entry.text);
				};
				listeners.add(listener);
				exited.then(() => {
					if (!listeners.has(listener)) return;
					clearTimeout(timer);
					listeners.delete(listener);
					reject(new Error(`${name}: exited before ${re}`));
				});
			});
		},
	};
}

// Starts a bus module (EXPORT_ES6, like gdbus-wasm-bus.mjs) in a dedicated
// Worker (dbus-wasm-bus-worker.mjs) instead of on this thread. Returns the
// process API of startProcess () (name, lines, exited, waitFor) plus ready
// (resolves when the bus is registered, rejects if the worker fails first)
// and router: connect (name) gives a page module a port to the bus, as
// DBusWasmRouter does; connectDirect (name) returns { key, port } for a port
// that is handed to another Worker, so its bytes never pass through this
// thread, and disconnect (key) ends that connection when the Worker is gone.
// With pthreadUrl (the URL of session-wasm's pthread-port.js), this thread
// makes the bus module's pthread Workers: a Worker that the bus Worker
// makes itself can block forever in Firefox under load.
export function startBusWorker({ bus, moduleUrl, wasmUrl, workerUrl, name, args = [], env = {}, onLine = null, pthreadUrl = null, implementation = 'wasm', services = [], onActivate = null, dropOnNativeOwner = [] }) {
	const worker = new Worker(workerUrl, { type: 'module', name });
	const threads = new Map();
	const lines = [];
	const listeners = new Set();
	let nextKey = 1;
	let exitResolve;
	let readyResolve;
	let readyReject;
	const exited = new Promise((resolve) => (exitResolve = resolve));
	const ready = new Promise((resolve, reject) => {
		readyResolve = resolve;
		readyReject = reject;
	});
	const emit = (stream, text) => {
		const entry = { stream, text };
		lines.push(entry);
		onLine?.(name, stream, text);
		for (const listener of listeners) listener(entry);
	};
	worker.onmessage = ({ data: m }) => {
		if (m.type === 'activate') {
			Promise.resolve().then(() => {
				if (!onActivate) throw Error('No D-Bus activation launcher');
				return onActivate(m.argv, m.name);
			}).then(code => {
				worker.postMessage({ type: 'activation-exit', name: m.name, id: m.id, reason: 'Service ' + m.name + ' exited with status ' + code });
			}, error => {
				worker.postMessage({ type: 'activation-exit', name: m.name, id: m.id, reason: String(error) });
			});
		}
		if (m.type === 'pthread-worker') {
			const thread = new Worker(pthreadUrl, { name: 'em-pthread' });
			thread.onerror = (event) => {
				event.preventDefault();
				worker.postMessage({ type: 'pthread-error', id: m.id, message: event.message, filename: event.filename, lineno: event.lineno });
			};
			thread.postMessage({ port: m.port, url: m.url, module: m.module }, [m.port]);
			threads.set(m.id, thread);
		}
		if (m.type === 'pthread-terminate') {
			threads.get(m.id)?.terminate();
			threads.delete(m.id);
		}
		if (m.type === 'line') emit(m.stream, m.text);
		if (m.type === 'bus-ready' && m.bus === bus) readyResolve();
		if (m.type === 'exit') {
			if (m.error) emit('stderr', m.error);
			readyReject(new Error(`${name} exited with ${m.code} before it served ${bus}`));
			exitResolve(m.code);
		}
	};
	worker.onerror = (event) => {
		const text = `${name}: worker error: ${event.message ?? event}`;
		emit('stderr', text);
		readyReject(new Error(text));
		exitResolve(-1);
	};
	worker.postMessage({ type: 'start', bus, moduleUrl, wasmUrl, name, args, env, pthreadUrl, implementation, services: [...services], dropOnNativeOwner: [...dropOnNativeOwner] });
	const open = (busName, nativePort = false) => {
		const key = nextKey++;
		const channel = new MessageChannel();
		worker.postMessage({ type: 'connect', bus: busName, key, port: channel.port2, nativePort }, [channel.port2]);
		return { key, port: channel.port1 };
	};
	const router = {
		whenBus: (busName) => (busName === bus ? ready : new Promise(() => {})),
		connect: (busName, options) => (busName === bus ? open(busName, options?.nativePort === true).port : null),
		connectDirect: (busName) => (busName === bus ? open(busName) : null),
		disconnect: (key) => worker.postMessage({ type: 'disconnect', key }),
		setServices: services => worker.postMessage({ type: 'activation-services', services: [...services] }),
	};
	return {
		name,
		lines,
		exited,
		ready,
		router,
		terminate: () => {
			worker.terminate();
			threads.forEach((thread) => thread.terminate());
			threads.clear();
		},
		waitFor(re, ms = 20000) {
			const found = lines.find((l) => re.test(l.text));
			if (found) return Promise.resolve(found.text);
			return new Promise((resolve, reject) => {
				const timer = setTimeout(() => {
					listeners.delete(listener);
					reject(new Error(`${name}: timed out waiting for ${re}`));
				}, ms);
				const listener = (entry) => {
					if (!re.test(entry.text)) return;
					clearTimeout(timer);
					listeners.delete(listener);
					resolve(entry.text);
				};
				listeners.add(listener);
				exited.then(() => {
					if (!listeners.has(listener)) return;
					clearTimeout(timer);
					listeners.delete(listener);
					reject(new Error(`${name}: exited before ${re}`));
				});
			});
		},
	};
}

// run a module to completion; resolves { code, stdout, stderr }
export async function runProcess(factory, options) {
	const proc = startProcess(factory, options);
	const code = await proc.exited;
	return {
		code,
		stdout: proc.lines.filter((l) => l.stream === 'stdout').map((l) => l.text),
		stderr: proc.lines.filter((l) => l.stream === 'stderr').map((l) => l.text),
	};
}
