// vibeOS page host for upstream GTK Broadway (broadway.js).
// Input and window geometry stay on the page; the display worker owns pixels.
(()=>{
'use strict';

const { record, loadScript } = window.vibeosBroadway;
const commands = {
	S: 'cmdShowSurface',
	H: 'cmdHideSurface',
	p: 'cmdSetTransientFor',
	d: 'cmdDeleteSurface',
	m: 'cmdMoveResizeSurface',
	r: 'cmdRaiseSurface',
	R: 'cmdLowerSurface',
	g: 'cmdGrabPointer',
	u: 'cmdUngrabPointer',
	C: 'cmdSetCursor'
};

window.vibeosStartDisplayWorker = async function(workerUrl = 'broadway-display-worker.js') {
	if(typeof window.cmdCreateSurface !== 'function')await loadScript('broadway.js');
	const worker = new Worker(workerUrl);
	const clients = new Map();
	const threads = new Map();
	const canvases = new Map();
	const managers = new Map();
	const snapshots = new Map();
	const queries = new Map();
	let nextId = 0;
	let stopped = false;
	let ready = false;

	function post(message, transfer = []) {
		if(stopped)throw new Error('Broadway display worker is closed');
		worker.postMessage(message, transfer);
	}

	function shutdown() {
		if(stopped)return;
		stopped = true;
		window.inputSocket = null;
		worker.terminate();
		for(const thread of threads.values())thread.terminate();
		threads.clear();
		for(const client of clients.values()) {
			client.selection?.close();
			client.worker.terminate();
		}
		clients.clear();
		canvases.clear();
		for(const resolve of snapshots.values())resolve(null);
		snapshots.clear();
		for(const { reject } of queries.values())reject(new Error('Broadway display worker is closed'));
		queries.clear();
		const callbacks = [...managers.values()];
		managers.clear();
		for(const onData of callbacks)onData({ bytes: new Uint8Array(0), closed: true, activated: [] });
	}

	function createSurface(args) {
		const [id] = args;
		window.cmdCreateSurface(...args);
		const canvas = window.surfaces[id].canvas;
		const offscreen = canvas.transferControlToOffscreen();
		canvases.set(id, canvas);
		canvas.vibeosSnapshot = (width, height, sample = false)=>new Promise((resolve)=>{
			if(stopped || canvases.get(id) !== canvas) {
				resolve(null);
				return;
			}
			const request = ++nextId;
			snapshots.set(request, resolve);
			try {
				post({ type: 'snapshot', request, id, width, height, sample });
			} catch(err) {
				snapshots.delete(request);
				record(`vibeos-host: FAIL snapshot ${err}`);
				resolve(null);
			}
		});
		post({ type: 'canvas', id, canvas: offscreen }, [offscreen]);
	}

	function command(msg) {
		window.lastSerial = msg.serial;
		const { op, args } = msg;
		if(op === 's') {
			createSurface(args);
		} else if(op === 'k') {
			window.showKeyboard = Boolean(args[0]);
			window.showKeyboardChanged = true;
		} else if(op === 'D') {
			record('vibeos-host: display disconnected');
			shutdown();
		} else if(Object.hasOwn(commands, op)) {
			window[commands[op]](...args);
			if(op === 'd')canvases.delete(args[0]);
		} else {
			throw new Error(`unknown Broadway command ${op}`);
		}
	}

	// The hidden session frame and HTML desktop share the page's store.
	function selectionConnection(client) {
		if(client.selection)return client.selection;
		try {
			const host = window.parent.vibeosClipboardHost;
			if(host)client.selection = host.connect((message)=>client.worker.postMessage(message));
		} catch {
			// Standalone demos have no desktop clipboard service.
		}
		return client.selection;
	}

	function onClientMessage(client, msg) {
		if(clients.get(client.name) !== client)return;
		switch(msg.type) {
		case 'log':
			record(msg.text);
			break;
		case 'open':
		case 'data':
		case 'shm':
		case 'shmforget':
			post({ type: 'client', name: client.name, msg });
			break;
		case 'selection-claim':
		case 'selection-release':
		case 'selection-convert':
		case 'selection-reply': {
			const selection = selectionConnection(client);
			if(selection)selection.receive(msg);
			else if(msg.type === 'selection-convert')client.worker.postMessage({
				type: 'selection-result', request: msg.request, data: null
			});
			break;
		}
		case 'exit':
			client.selection?.close();
			record(`vibeos-host: client ${client.name} exited`);
			post({ type: 'client', name: client.name, msg });
			client.worker.terminate();
			clients.delete(client.name);
			break;
		default:
			if(client.onMessage)client.onMessage(msg);
		}
	}

	function spawn(name, args, options = {}) {
		const client = { name, streams: new Map(), bell: null, onMessage: options.onMessage, worker: new Worker(options.worker || 'gtk-client-worker.js') };
		clients.set(name, client);
		client.worker.onmessage = (e)=>{
			try {
				onClientMessage(client, e.data);
			} catch(err) {
				record(`vibeos-host: FAIL client message ${err.stack || err}`);
			}
		};
		client.worker.onerror = (e)=>{
			client.selection?.close();
			client.selection = null;
			record(`vibeos-host: FAIL worker ${name} ${e.message}`);
		};
		const query = new URLSearchParams(location.search);
		const env = {};
		if(query.has('gdk_debug'))env.GDK_DEBUG = query.get('gdk_debug');
		const init = options.init ? { ...options.init, env: { ...env, ...options.init.env } } : { args: ['--name', name, ...args], env };
		if(options.worker === 'proc-worker.js') {
			// The kernel still owns the process lifecycle on the page, but
			// Broadway streams can travel directly between the two workers.
			const { port1, port2 } = new MessageChannel();
			post({ type: 'client-port', name, port: port1 }, [port1]);
			client.worker.postMessage({ ...init, displayPort: port2 }, [port2, ...(init.kernelPort ? [init.kernelPort] : [])]);
		} else {
			client.worker.postMessage(init);
		}
		return client;
	}

	const display = {
		openManager(onData) {
			const id = ++nextId;
			managers.set(id, onData);
			post({ type: 'manager-open', id });
			return {
				write(bytes) {
					if(managers.has(id))post({ type: 'manager-write', id, bytes });
				},
				close() {
					if(!managers.delete(id))return;
					post({ type: 'manager-close', id });
				}
			};
		},
		toplevels() {
			return new Promise((resolve, reject)=>{
				const request = ++nextId;
				queries.set(request, { resolve, reject });
				try {
					post({ type: 'toplevels', request });
				} catch(err) {
					queries.delete(request);
					reject(err);
				}
			});
		}
	};

	await new Promise((resolve, reject)=>{
		function fail(err) {
			record(`vibeos-host: FAIL display worker ${err.stack || err}`);
			shutdown();
			if(!ready)reject(err);
		}
		worker.onerror = (e)=>fail(new Error(e.message || 'display worker error'));
		worker.onmessageerror = ()=>fail(new Error('display worker message could not be decoded'));
		worker.onmessage = ({ data: msg })=>{
			try {
				switch(msg.type) {
				case 'pthread-worker': {
					const thread = new Worker('pthread-port.js', { name: 'em-pthread' });
					thread.onerror = (event)=>{
						event.preventDefault();
						post({ type: 'pthread-error', id: msg.id, message: event.message, filename: event.filename, lineno: event.lineno });
					};
					// MODULARIZE's _scriptName in an importScripts host is the host URL.
					// The pthread must run the Emscripten loader, not this display host.
					thread.postMessage({ port: msg.port, url: new URL('broadwayd.js', location.href).href, module: false }, [msg.port]);
					threads.set(msg.id, thread);
					break;
				}
				case 'pthread-terminate':
					threads.get(msg.id)?.terminate();
					threads.delete(msg.id);
					break;
				case 'ready': {
					if(ready)break;
					const originalResize = window.resizeCanvas;
					window.resizeCanvas = (canvas, width, height)=>{
						const id = canvas.surface?.id;
						if(canvases.get(id) !== canvas) {
							originalResize(canvas, width, height);
							return;
						}
						// GTK WM sets its own logical CSS dimensions.
						if(!canvas.classList.contains('vo-gtk-surface')) {
							canvas.style.width = `${canvas.surface.width}px`;
							canvas.style.height = `${canvas.surface.height}px`;
						}
						post({ type: 'resize', id, width, height });
					};
					window.inputSocket = {
						send(bytes) {
							post({ type: 'input', bytes }, [bytes]);
						},
						close: shutdown
					};
					window.vibeosSpawn = spawn;
					window.vibeosClients = clients;
					window.vibeosDisplay = display;
					window.active = true;
					window.start();
					record(`vibeos-host: browser size ${window.innerWidth}x${window.innerHeight} sent to broadwayd`);
					ready = true;
					resolve();
					break;
				}
				case 'command':
					command(msg);
					break;
				case 'serial':
					window.lastSerial = msg.serial;
					break;
				case 'deliver': {
					const client = clients.get(msg.name);
					if(client)client.worker.postMessage(msg.msg);
					break;
				}
				case 'manager-data': {
					const onData = managers.get(msg.id);
					if(msg.closed)managers.delete(msg.id);
					if(onData)onData({ bytes: msg.bytes, closed: msg.closed, activated: msg.activated });
					break;
				}
				case 'snapshot': {
					const resolveSnapshot = snapshots.get(msg.request);
					snapshots.delete(msg.request);
					if(resolveSnapshot)resolveSnapshot(msg.bitmap);
					else msg.bitmap?.close();
					break;
				}
				case 'toplevels': {
					const query = queries.get(msg.request);
					queries.delete(msg.request);
					if(query)query.resolve(msg.value);
					break;
				}
				case 'fatal':
					fail(new Error(msg.text));
					break;
				case 'log':
					record(msg.text);
					break;
				}
			} catch(err) {
				fail(err);
			}
		};
		post({ type: 'init', width: window.innerWidth, height: window.innerHeight });
	});

	window.addEventListener('pagehide', (event)=>{
		if(!event.persisted)shutdown();
	});
	if(window.vibeosSplitReady)window.vibeosSplitReady();
};
})();
