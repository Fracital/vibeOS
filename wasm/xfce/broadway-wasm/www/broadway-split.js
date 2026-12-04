// vibeOS: one Broadway display shared by several separately loaded wasm
// modules, as XFCE needs (xfce4-session, xfce4-panel and each application
// are separate processes).
//
//  page:    broadwayd.wasm (upstream broadwayd, no GTK) and upstream
//           broadway.js. broadwayd is event driven, so it runs only when a
//           client or the browser sends it bytes.
//  workers: gtk-client.wasm, one instance per application, each with its
//           own linear memory, main () and gtk_main ().
//
// Each client's unchanged Broadway byte streams (GDK's display connection,
// and for example libxfce4windowing's manager connection) reach broadwayd
// through postMessage, one broadwayd client per stream. Bytes back go
// either into a ring per stream in the client's shared memory (a client
// whose main () sleeps on the worker's own thread, gtk-client.wasm) or back
// to the worker as a message that writes them into the stream's pipe (a
// client whose main () runs on a pthread, xfce4-panel).
// Window pixels stay in the client's memory: the client publishes each
// surface's name and address, and broadwayd copies the surface into its own
// memory when it opens it and at every BROADWAY_REQUEST_UPDATE (see
// daemon_client_scan () in broadway-wasm-host.c for why that is never
// stale). A client that exits closes its stream, and broadwayd destroys its
// windows as for a process that died.
(()=>{
'use strict';

const { record, scratch, readAll, startBroadwayJs } = window.vibeosBroadway;
const ringHeader = 32;
const clients = new Map();
const surfaces = new Map();
let daemon = null;
let socket = null;
let toHeap = null;
// true once broadwayd runs and broadway.js has connected to it, as for a
// client spawned on an eager boot
let accepting = false;

function drainBrowser() {
	if(socket == null)return;
	const got = readAll(daemon, (ptr, max)=>daemon._broadway_wasm_browser_recv(ptr, max));
	if(got.bytes.length > 0 || got.closed)socket.deliver(got.bytes, got.closed);
}

function ringBell(client) {
	Atomics.add(client.bell, 0, 1);
	Atomics.notify(client.bell, 0);
}

// daemon to client: [seq, head, tail, closed, cap] then data, as in
// BroadwayWasmRing; the page only advances head, the client only tail
function flushRing(client, stream) {
	const h = stream.header;
	const cap = stream.cap;
	let wrote = false;
	while(stream.queue.length > 0) {
		const chunk = stream.queue[0];
		const head = Atomics.load(h, 1) >>> 0;
		const tail = Atomics.load(h, 2) >>> 0;
		const free = cap - ((head - tail) >>> 0);
		if(free === 0)break;
		const count = Math.min(free, chunk.length - stream.queueOffset);
		const at = head & (cap - 1);
		const first = Math.min(count, cap - at);
		const from = stream.queueOffset;
		stream.data.set(chunk.subarray(from, from + first), at);
		if(count > first)stream.data.set(chunk.subarray(from + first, from + count), 0);
		Atomics.store(h, 1, (head + count) | 0);
		stream.queueOffset += count;
		if(stream.queueOffset === chunk.length) {
			stream.queue.shift();
			stream.queueOffset = 0;
		}
		wrote = true;
	}
	if(wrote) {
		Atomics.add(h, 0, 1);
		Atomics.notify(h, 0);
		ringBell(client);
	}
	// a full ring: the client is busy, try again shortly
	if(stream.queue.length > 0 && !stream.retry)stream.retry = setTimeout(()=>{
		stream.retry = 0;
		flushRing(client, stream);
	}, 2);
}

function drainStream(client, index, stream) {
	if(stream.id < 0)return;
	const got = readAll(daemon, (ptr, max)=>daemon._broadway_wasm_daemon_client_read(stream.id, ptr, max));
	if(stream.header == null) {
		// pipe mode: the worker writes the bytes into the stream's pipe
		if(got.bytes.length > 0)client.worker.postMessage({ type: 'deliver', stream: index, bytes: got.bytes }, [got.bytes.buffer]);
		if(got.closed && !stream.closed) {
			stream.closed = true;
			client.worker.postMessage({ type: 'deliver', stream: index, eof: true });
		}
		return;
	}
	if(got.bytes.length > 0) {
		stream.queue.push(got.bytes);
		flushRing(client, stream);
	}
	if(got.closed && Atomics.load(stream.header, 3) === 0) {
		Atomics.store(stream.header, 3, 1);
		Atomics.add(stream.header, 0, 1);
		Atomics.notify(stream.header, 0);
		ringBell(client);
	}
}

function drainClients() {
	clients.forEach((e)=>e.streams.forEach((stream, index)=>drainStream(e, index, stream)));
}

function drainAll() {
	drainClients();
	drainBrowser();
}

function forgetClient(client) {
	[...surfaces].forEach(([name, e])=>{
		if(e.client === client)surfaces.delete(name);
	});
}

function closeStreams(client) {
	client.streams.forEach((stream)=>{
		if(stream.id >= 0)daemon._broadway_wasm_daemon_client_close(stream.id);
		stream.id = -1;
	});
}

// The hidden session frame and the HTML desktop share the page's store.
function selectionConnection(client) {
	if(client.selection)return client.selection;
	try {
		const host = window.parent.vibeosClipboardHost;
		if(host)client.selection = host.connect((message)=>client.worker.postMessage(message));
	} catch {
		// Standalone demo pages have no desktop clipboard service.
	}
	return client.selection;
}

function onClientMessage(client, msg) {
	switch(msg.type) {
	case 'log':
		record(msg.text);
		break;
	case 'open': {
		const stream = { id: daemon._broadway_wasm_daemon_client_open(), queue: [], queueOffset: 0, retry: 0, header: null, closed: false };
		client.memory = msg.memory;
		if(msg.ring) {
			stream.cap = msg.cap;
			stream.header = new Int32Array(msg.memory.buffer, msg.ring, ringHeader / 4);
			stream.data = new Uint8Array(msg.memory.buffer, msg.ring + ringHeader, msg.cap);
			client.bell = new Int32Array(msg.memory.buffer, msg.bell, 1);
		}
		client.streams.set(msg.stream, stream);
		if(stream.id < 0)record(`vibeos-host: FAIL daemon_client_open ${stream.id}`);
		record(`vibeos-host: client ${client.name} stream ${msg.stream} connected to broadwayd as client ${stream.id} (${msg.ring ? 'ring' : 'pipe'})`);
		drainAll();
		break;
	}
	case 'data': {
		const stream = client.streams.get(msg.stream);
		// broadwayd parses and answers synchronously; refresh happens inside
		if(stream == null || daemon._broadway_wasm_daemon_client_write(stream.id, toHeap(new Uint8Array(msg.bytes)), msg.bytes.byteLength) < 0) {
			record(`vibeos-host: FAIL write to broadwayd for ${client.name} stream ${msg.stream}`);
		}
		drainAll();
		break;
	}
	case 'shm':
		if(surfaces.has(msg.name))record(`vibeos-host: FAIL surface name collision ${msg.name}`);
		surfaces.set(msg.name, { client, ptr: msg.ptr, size: msg.size });
		break;
	case 'shmforget':
		if(surfaces.get(msg.name)?.client === client)surfaces.delete(msg.name);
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
		closeStreams(client);
		forgetClient(client);
		drainAll();
		client.worker.terminate();
		clients.delete(client.name);
		break;
	default:
		if(client.onMessage)client.onMessage(msg);
	}
}

// messages that reach broadwayd itself; on a deferred boot a client
// spawned before broadwayd and broadway.js are up keeps these, in order,
// until start () replays them (deliverHeld ())
const daemonMessages = new Set(['open', 'data', 'exit']);

function deliver(client, msg) {
	try {
		onClientMessage(client, msg);
	} catch (err) {
		record(`vibeos-host: FAIL client message ${err && err.stack ? err.stack : err}`);
	}
}

function deliverHeld() {
	clients.forEach((client)=>{
		const held = client.held;
		client.held = [];
		held.forEach((msg)=>deliver(client, msg));
	});
}

// launches a GTK application module in its own worker. options.worker
// and options.init choose another worker script and start message (see
// xfce-client-worker.js); options.onMessage receives other message types.
// It returns the client synchronously, also on a deferred boot before
// broadwayd has loaded: proc-kernel.mjs (display.createWorker in
// vibeos-session.mjs) and kernel-worker-broker.mjs (spawnDisplay) read
// client.worker at once. An async vibeosSpawn handed them a Promise, so the
// kernel held no handle on the process's worker, never answered it, and
// xfce4-terminal never mapped a window (train 6 session smoke, 2026-12-02).
function spawn(name, args, options = {}) {
	const client = { name, streams: new Map(), bell: null, held: [], onMessage: options.onMessage, worker: new Worker(options.worker || 'gtk-client-worker.js') };
	clients.set(name, client);
	client.worker.onmessage = (e)=>{
		if(!accepting && daemonMessages.has(e.data?.type)) {
			client.held.push(e.data);
			return;
		}
		deliver(client, e.data);
	};
	client.worker.onerror = (e)=>record(`vibeos-host: FAIL worker ${name} ${e.message}`);
	const query = new URLSearchParams(location.search);
	const env = {};
	if(query.has('gdk_debug'))env.GDK_DEBUG = query.get('gdk_debug');
	const init = options.init ? { ...options.init, env: { ...env, ...options.init.env } } : { args: ['--name', name, ...args], env };
	client.worker.postMessage(init, init.kernelPort ? [init.kernelPort] : []);
	return client;
}

const transport = {
	connect(s) {
		socket = s;
		const res = daemon._broadway_wasm_browser_connect();
		if(res < 0)throw new Error(`broadway_wasm_browser_connect failed: ${res}`);
	},
	send(bytes) {
		const res = daemon._broadway_wasm_browser_send(toHeap(bytes), bytes.length);
		if(res < 0)throw new Error(`broadway stream send failed: ${res}`);
		drainAll();
	},
	close(s) {
		if(socket !== s)return;
		daemon._broadway_wasm_browser_close();
		socket = null;
	}
};

async function start() {
	if(!crossOriginIsolated)record('vibeos-host: FAIL page is not cross-origin isolated');
	await window.vibeosBroadway.loadScript('broadwayd.js');
	daemon = await window.createBroadwayDaemon({
		broadwayHost: {
			// a view of the publishing client's memory, read by broadwayd
			shmSource(name, size) {
				const e = surfaces.get(name);
				if(e == null || e.size < size)return null;
				return new Uint8Array(e.client.memory.buffer, e.ptr, size);
			}
		},
		print: (text)=>record(text),
		printErr: (text)=>record(`stderr: ${text}`)
	});
	toHeap = scratch(daemon);
	daemon._broadway_wasm_init();
	window.vibeosDaemon = daemon;
	window.vibeosSpawn = spawn;
	// a page module that writes to broadwayd itself (the vibeOS window
	// manager's toplevel registry stream, src/dom/gtkWm.ts) calls this
	// afterwards: broadwayd's answers to the clients and to broadway.js
	// move only when the page drains them
	window.vibeosSplitFlush = drainAll;
	window.vibeosClients = clients;
	record('vibeos-host: broadwayd module ready');
	await startBroadwayJs(transport);
	// a page that attaches the vibeOS window manager only once its first GTK
	// client arrives (vibeos-session.mjs on an all-JS boot) does it here:
	// vibeosGtkWm.attach wraps broadwayd and broadway.js, so it must come
	// before the held client messages create any surface
	if(window.vibeosSplitBeforeClients) {
		try {
			window.vibeosSplitBeforeClients();
		} catch (err) {
			record(`vibeos-host: FAIL before clients ${err && err.stack ? err.stack : err}`);
		}
	}
	accepting = true;
	deliverHeld();
	if(window.vibeosSplitReady)window.vibeosSplitReady();
	const query = new URLSearchParams(location.search);
	if(window.vibeosSplitNoApps)return;
	const apps = query.has('apps') ? query.get('apps').split(',') : ['A:40:40', 'B:470:80'];
	apps.forEach((e)=>{
		const [name, x, y] = e.split(':');
		spawn(name, ['--title', `vibeOS GTK client ${name}`, '--x', x || '40', '--y', y || '40']);
	});
}

// Boot-eager start when a GTK wasm program is reachable on this boot,
// deferred start otherwise. Every GTK wasm program is replaced by its JS
// port by default (src/vgtk/platform/nativeDefaults.ts defaultNativePorts),
// so broadwayd.wasm (4.3 MB) is dead weight on a default desktop cold load.
// Eager also when:
// - the page is not in a frame: a standalone session or demo page has no
//   JS port host (vibeos-session.mjs gets no vibeosNativePortFactory), so
//   every GTK program on it is wasm (the session smoke's ?apps=xfce4-terminal);
// - ?wm=1: src/dom/nativeSession.ts sets it exactly when a wasm GTK program
//   is reachable, and vibeosGtkWm.attach needs the daemon before any
//   program starts.
// A deferred boot starts broadwayd on the first vibeosSpawn through
// ensureDaemon ().
const gtkWasmProgramIds = ['panel', 'xfdesktop', 'notifyd', 'taskmanager', 'appfinder', 'session', 'settings', 'xfwm4-settings', 'xfdesktop-settings', 'about', 'notifyd-config', 'thunar', 'terminal', 'mousepad'];
const jsPortDefaults = new Set(['panel', 'xfdesktop', 'notifyd', 'taskmanager', 'appfinder', 'session', 'settings', 'xfwm4-settings', 'xfdesktop-settings', 'about', 'xfconf-query', 'notifyd-config', 'thunar', 'terminal', 'mousepad', 'fastfetch', 'busybox', 'screenshooter']);
const startQuery = new URLSearchParams(location.search);
const isJsPortOn = (id)=>(startQuery.get('native-'+id) ?? startQuery.get('native-all') ?? (jsPortDefaults.has(id) ? '1' : null)) === '1';
const anyGtkWasm = gtkWasmProgramIds.some((id)=>!isJsPortOn(id));
const eager = window.parent === window || startQuery.get('wm') === '1' || anyGtkWasm;
let starting = null;
const ensureDaemon = ()=>(starting ??= start().catch((err)=>{record(`vibeos-host: FAIL start ${err && err.stack ? err.stack : err}`); starting = null; throw err;}));
if(eager) {
	void ensureDaemon().catch(()=>{});
} else {
	// vibeosSpawn stays synchronous (see spawn ()); it only starts the
	// daemon, and the client's display messages wait in client.held
	window.vibeosSpawn = (name, args, options)=>{
		void ensureDaemon().catch(()=>{});
		return spawn(name, args, options);
	};
	window.vibeosSplitFlush = ()=>{};
	window.vibeosClients = clients;
	if(window.vibeosSplitReady)window.vibeosSplitReady();
	record('vibeos-host: broadwayd deferred (all-JS default; loads on first vibeosSpawn)');
}
window.vibeosEnsureDaemon = ensureDaemon;
})();
