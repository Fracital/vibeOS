// vibeOS: Broadway display worker. The upstream GTK parser and damage decoder
// are loaded from the same generated distribution as the page.
importScripts('pthread-port.js');
importScripts('broadway-socket.js', 'rawinflate.min.js', 'broadway.js', 'broadwayd.js');
(()=>{
'use strict';

const { scratch, readAll, createSocketClass } = self.vibeosBroadway;
const record = (text)=>self.postMessage({ type: 'log', text: String(text) });
const managers = new Map();
const pending = [];
let ready = false;
let starting = false;
const pthreadError = self.vibeosPageThreads((msg, transfer)=>self.postMessage(msg, transfer));

const ringHeader = 32;
const clients = new Map();
const surfaces = new Map();
let daemon = null;
let socket = null;
let toHeap = null;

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
	drainManagers();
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
		if(stream.retry)clearTimeout(stream.retry);
		stream.queue.length = 0;
	});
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
	case 'exit':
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

function drainManagers() {
	managers.forEach((manager, id)=>{
		const got = readAll(daemon, (ptr, max)=>daemon._broadway_wasm_daemon_client_read(manager.stream, ptr, max));
		if(!got.bytes.length && !got.closed)return;
		const all = new Uint8Array(manager.buffer.length + got.bytes.length);
		all.set(manager.buffer);
		all.set(got.bytes, manager.buffer.length);
		const activated = [];
		let at = 0;
		while(all.length - at >= 12) {
			const view = new DataView(all.buffer, at);
			const size = view.getUint32(0, true);
			if(size < 12)throw new Error('invalid manager reply size');
			if(size > all.length - at)break;
			if(size >= 16 && view.getUint32(8, true) === 0x7603) {
				const active = view.getInt32(12, true);
				if(active > 0 && daemon._broadway_wasm_toplevels_take_activation?.(active) === 1)activated.push(active);
			}
			at += size;
		}
		manager.buffer = all.slice(at);
		self.postMessage({ type: 'manager-data', id, bytes: got.bytes, closed: got.closed, activated }, [got.bytes.buffer]);
		if(got.closed)managers.delete(id);
	});
}

function paint(id) {
	const surface = self.surfaces[id];
	if(surface?.imageData)(surface.context || (surface.context = surface.canvas.getContext('2d'))).putImageData(surface.imageData, 0, 0);
}

function resize(id, width, height) {
	const surface = self.surfaces[id];
	if(!surface)return;
	const canvas = surface.canvas;
	if(canvas.width === width && canvas.height === height)return;
	canvas.width = width;
	canvas.height = height;
	paint(id);
	surface.bufferNeedsFullPaint = true;
}

function dispatch(message) {
	const cmd = new self.BinCommands(message);
	while(cmd.pos < cmd.length) {
		const op = cmd.get_char();
		const serial = cmd.get_32();
		let args;
		switch(op) {
		case 's': {
			const id = cmd.get_16();
			const x = cmd.get_16s();
			const y = cmd.get_16s();
			const width = cmd.get_16();
			const height = cmd.get_16();
			args = [id, x, y, width, height, cmd.get_bool()];
			self.surfaces[id] = { id, canvas: new OffscreenCanvas(width, height), imageData: null };
			break;
		}
		case 'S': case 'H': case 'r': case 'R':
			args = [cmd.get_16()];
			break;
		case 'd': {
			const id = cmd.get_16();
			delete self.surfaces[id];
			args = [id];
			break;
		}
		case 'p':
			args = [cmd.get_16(), cmd.get_16()];
			break;
		case 'm': {
			const id = cmd.get_16();
			const flags = cmd.get_flags();
			const hasPos = flags & 1;
			const x = hasPos ? cmd.get_16s() : undefined;
			const y = hasPos ? cmd.get_16s() : undefined;
			const hasSize = flags & 2;
			const width = hasSize ? cmd.get_16() : undefined;
			const height = hasSize ? cmd.get_16() : undefined;
			if(hasSize)resize(id, width, height);
			args = [id, hasPos, x, y, hasSize, width, height];
			break;
		}
		case 'b': case 'B': {
			const id = cmd.get_16();
			const width = cmd.get_16();
			const height = cmd.get_16();
			resize(id, width, height);
			self.cmdPutBuffer(id, width, height, cmd.get_data(), op === 'B');

			self.postMessage({ type: 'serial', serial });
			continue;
		}
		case 'g':
			args = [cmd.get_16(), cmd.get_bool()];
			break;
		case 'C': {
			// broadway-cursor.inc.c: id, kind, width, height, xhot, yhot,
			// scale, then the name or RGBA bytes; copied so the message does
			// not clone the whole socket buffer
			const fields = [];
			for(let i = 0; i < 7; i++)fields.push(cmd.get_16());
			args = [...fields, cmd.get_data().slice()];
			break;
		}
		case 'u': case 'D':
			args = [];
			break;
		case 'k':
			args = [cmd.get_16() !== 0];
			break;
		default:
			throw new Error('unknown Broadway command ' + op);
		}
		self.postMessage({ type: 'command', serial, op, args });
	}
}

async function start(msg) {
	if(starting)return;
	starting = true;
	if(!crossOriginIsolated)throw new Error('display worker requires cross-origin isolation');
	daemon = await self.createBroadwayDaemon({
		broadwayHost: {
			shmSource(name, size) {
				const e = surfaces.get(name);
				if(e == null || e.size < size)return null;
				return new Uint8Array(e.client.memory.buffer, e.ptr, size);
			}
		},
		print: record,
		printErr: (text)=>record('stderr: ' + text)
	});
	toHeap = scratch(daemon);
	daemon._broadway_wasm_init();
	// Only the Worker understands the local raw-diff opcode.
	if (daemon._broadway_wasm_raw_buffers) {
		daemon._broadway_wasm_raw_buffers(1);
		record('vibeos-host: raw Broadway buffers enabled');
	}
	const Socket = createSocketClass(transport);
	const ws = new Socket(location.href, 'broadway');
	ws.binaryType = 'arraybuffer';
	ws.onmessage = (event)=>dispatch(event.data);
	ws.onclose = ()=>record('vibeos-host: display socket closed');
	ws.onopen = ()=>{
		// prime the monitor before GTK clients connect, as in the page path.
		const input = new ArrayBuffer(20);
		const view = new DataView(input);
		[100, 0, 0, msg.width || 1025, msg.height || 769].forEach((value, i)=>view.setInt32(i * 4, value, false));
		ws.send(input);
		ready = true;
		self.postMessage({ type: 'ready' });
		pending.splice(0).forEach(receive);
	};
}

function clientFor(name) {
	let client = clients.get(name);
	if(!client) {
		client = {
			name, streams: new Map(), bell: null,
			worker: {
				postMessage(msg, transfer = []) {
					if(client.port)client.port.postMessage(msg, transfer);
					else self.postMessage({ type: 'deliver', name, msg }, transfer);
				},
				terminate() { client.port?.close(); }
			}
		};
		clients.set(name, client);
	}
	return client;
}

function snapshot(msg) {
	const source = self.surfaces[msg.id]?.canvas;
	let bitmap = null;
	if(source && source.width && source.height) {
		const canvas = new OffscreenCanvas(msg.sample ? 4 : Math.max(1, msg.width || source.width),
			msg.sample ? 1 : Math.max(1, msg.height || source.height));
		const ctx = canvas.getContext('2d');
		if(msg.sample) {
			ctx.imageSmoothingEnabled = false;
			const points = [[0, 0], [.5, .5], [.9, .1], [.1, .9]];
			points.forEach(([x, y], i)=>{
				ctx.drawImage(source, Math.floor(x * source.width), Math.floor(y * source.height), 1, 1, i, 0, 1, 1);
			});
		} else {
			// the xfwm tabwin asks for a 128 px window preview. One nearest-neighbor draw from a
			// 700 px surface kept one source pixel in five and broke every glyph; halve with
			// smoothing until within 2x of the target, then draw the last step at high quality
			let step = source;
			let w = source.width;
			let h = source.height;
			while(w > canvas.width * 2 && h > canvas.height * 2) {
				w = Math.ceil(w / 2);
				h = Math.ceil(h / 2);
				const half = new OffscreenCanvas(w, h);
				const hctx = half.getContext('2d');
				hctx.imageSmoothingQuality = 'high';
				hctx.drawImage(step, 0, 0, w, h);
				step = half;
			}
			ctx.imageSmoothingQuality = 'high';
			ctx.drawImage(step, 0, 0, canvas.width, canvas.height);
		}
		bitmap = canvas.transferToImageBitmap();
	}
	self.postMessage({ type: 'snapshot', request: msg.request, bitmap }, bitmap ? [bitmap] : []);
}

function receive(msg) {
	if(msg.type === 'pthread-error') {
		pthreadError(msg);
		return;
	}
	if(msg.type === 'init') {
		start(msg).catch((err)=>self.postMessage({ type: 'fatal', text: String(err.stack || err) }));
		return;
	}
	if(!ready) {
		pending.push(msg);
		return;
	}
	switch(msg.type) {
	case 'input':
		socket.send(msg.bytes);
		break;
	case 'client':
		if(msg.msg.type !== 'exit' || clients.has(msg.name))
			onClientMessage(clientFor(msg.name), msg.msg);
		break;
	case 'client-port': {
		const client = clientFor(msg.name);
		client.port?.close();
		client.port = msg.port;
		msg.port.onmessage = ({ data })=>{
			if(clients.get(msg.name) !== client || client.port !== msg.port)return;
			try {
				onClientMessage(client, data);
			} catch(err) {
				record('vibeos-host: FAIL direct client message ' + err.stack);
			}
		};
		break;
	}
	case 'canvas': {
		const surface = self.surfaces[msg.id];
		if(surface) {
			msg.canvas.width = surface.canvas.width;
			msg.canvas.height = surface.canvas.height;
			surface.canvas = msg.canvas;
			surface.context = null;
			paint(msg.id);
			surface.bufferNeedsFullPaint = true;
		}
		break;
	}
	case 'resize':
		resize(msg.id, msg.width, msg.height);
		break;
	case 'manager-open': {
		const stream = daemon._broadway_wasm_daemon_client_open();
		if(stream < 0)throw new Error('manager stream open failed');
		managers.set(msg.id, { stream, buffer: new Uint8Array(0) });
		drainAll();
		break;
	}
	case 'manager-write': {
		const manager = managers.get(msg.id);
		if(manager && daemon._broadway_wasm_daemon_client_write(manager.stream, toHeap(msg.bytes), msg.bytes.length) < 0)
			throw new Error('manager write failed');
		drainAll();
		break;
	}
	case 'manager-close': {
		const manager = managers.get(msg.id);
		if(manager)daemon._broadway_wasm_daemon_client_close(manager.stream);
		managers.delete(msg.id);
		drainAll();
		break;
	}
	case 'snapshot':
		snapshot(msg);
		break;
	case 'toplevels':
		self.postMessage({ type: 'toplevels', request: msg.request, value: daemon.UTF8ToString(daemon._broadway_wasm_toplevels_json()) });
		break;
	}
}

self.onmessage = (event)=>{
	try {
		receive(event.data);
	} catch(err) {
		record('vibeos-host: FAIL display message ' + err.stack);
	}
};
})();
