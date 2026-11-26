// vibeOS: a WebSocket-compatible object for upstream GTK broadway.js.
//
// Upstream broadway.js (served unmodified next to this file) opens a
// WebSocket to broadwayd. Here broadwayd is a wasm module in this page, so
// the socket's bytes travel through an in-module stream instead of TCP. It
// still sends a genuine HTTP upgrade request, verifies the RFC 6455 accept
// key, and masks and unframes every message, because broadwayd's own HTTP
// and frame parser is what reads them. The page script supplies the
// transport: connect (), send (bytes) and close ().

// wrapped so no name collides with broadway.js globals (it defines log, connect, ...)
(()=>{
'use strict';

const wsMagic = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const log = [];

globalThis.vibeosGtkLog = log;

function record(line) {
	log.push(line);
	console.log(line);
}

async function acceptKey(key) {
	const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(key + wsMagic));
	return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

function frame(opcode, payload) {
	const len = payload.length;
	const header = len < 126 ? 2 : len <= 0xffff ? 4 : 10;
	const out = new Uint8Array(header + 4 + len);
	out[0] = 0x80 | opcode;
	if(len < 126) {
		out[1] = 0x80 | len;
	} else if(len <= 0xffff) {
		out[1] = 0x80 | 126;
		out[2] = len >> 8;
		out[3] = len & 0xff;
	} else {
		out[1] = 0x80 | 127;
		new DataView(out.buffer).setBigUint64(2, BigInt(len));
	}
	const mask = crypto.getRandomValues(new Uint8Array(4));
	out.set(mask, header);
	for(let i = 0; i < len; i++)out[header + 4 + i] = payload[i] ^ mask[i & 3];
	return out;
}

function createSocketClass(transport) {
	return class WasmBroadwaySocket {
		static CONNECTING = 0;
		static OPEN = 1;
		static CLOSING = 2;
		static CLOSED = 3;

		constructor(url, protocol) {
			this.url = url;
			this.protocol = protocol || '';
			this.binaryType = 'blob';
			this.readyState = WasmBroadwaySocket.CONNECTING;
			this.onopen = null;
			this.onmessage = null;
			this.onclose = null;
			this.onerror = null;
			this.buffer = new Uint8Array(0);
			this.handshake = true;
			this.draining = Promise.resolve();
			const keyBytes = crypto.getRandomValues(new Uint8Array(16));
			this.key = btoa(String.fromCharCode(...keyBytes));

			transport.connect(this);
			const request = [
				'GET /socket HTTP/1.1',
				`Host: ${location.host || 'vibeos.wasm'}`,
				'Upgrade: websocket',
				'Connection: Upgrade',
				`Sec-WebSocket-Key: ${this.key}`,
				`Sec-WebSocket-Protocol: ${this.protocol}`,
				'Sec-WebSocket-Version: 13',
				`Origin: ${location.origin}`,
				'',
				''
			].join('\r\n');
			transport.send(new TextEncoder().encode(request));
		}

		send(data) {
			if(this.readyState !== WasmBroadwaySocket.OPEN)throw new Error('socket is not open');
			const payload = data instanceof ArrayBuffer ? new Uint8Array(data) :
				new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
			transport.send(frame(0x2, payload));
		}

		close() {
			if(this.readyState >= WasmBroadwaySocket.CLOSING)return;
			this.readyState = WasmBroadwaySocket.CLOSING;
			try {
				transport.send(frame(0x8, new Uint8Array(0)));
			} catch {
				// the daemon may already have dropped the stream
			}
			this.finish();
		}

		finish() {
			if(this.readyState === WasmBroadwaySocket.CLOSED)return;
			this.readyState = WasmBroadwaySocket.CLOSED;
			transport.close(this);
			if(this.onclose)this.onclose({ code: 1000, reason: '', wasClean: true });
		}

		// bytes from broadwayd, in order; the handshake check is asynchronous
		deliver(chunk, closed) {
			this.draining = this.draining.then(async ()=>{
				if(chunk.length > 0)await this.receive(chunk);
				if(closed)this.finish();
			}).catch((err)=>record(`vibeos-host: FAIL receive ${err}`));
		}

		async receive(chunk) {
			const merged = new Uint8Array(this.buffer.length + chunk.length);
			merged.set(this.buffer);
			merged.set(chunk, this.buffer.length);
			this.buffer = merged;
			if(this.handshake && !(await this.readHandshake()))return;
			this.readFrames();
		}

		async readHandshake() {
			const text = new TextDecoder('latin1').decode(this.buffer);
			const end = text.indexOf('\r\n\r\n');
			if(end < 0)return false;
			const head = text.slice(0, end).split('\r\n');
			const accept = head.find((e)=>/^sec-websocket-accept:/i.test(e));
			const expected = await acceptKey(this.key);
			if(!/^HTTP\/1\.[01] 101 /.test(head[0]) || accept == null || accept.split(':')[1].trim() !== expected) {
				record(`vibeos-host: FAIL handshake ${head[0]}`);
				if(this.onerror)this.onerror(new Event('error'));
				this.finish();
				return false;
			}
			this.handshake = false;
			this.buffer = this.buffer.slice(end + 4);
			this.readyState = WasmBroadwaySocket.OPEN;
			record('vibeos-host: websocket handshake accepted by broadwayd');
			if(this.onopen)this.onopen(new Event('open'));
			return true;
		}

		readFrames() {
			while(this.buffer.length >= 2) {
				const b = this.buffer;
				const opcode = b[0] & 0x0f;
				let len = b[1] & 0x7f;
				let offset = 2;
				if(len === 126) {
					if(b.length < 4)return;
					len = (b[2] << 8) | b[3];
					offset = 4;
				} else if(len === 127) {
					if(b.length < 10)return;
					len = Number(new DataView(b.buffer, b.byteOffset + 2, 8).getBigUint64(0));
					offset = 10;
				}
				if(b[1] & 0x80)offset += 4;
				if(b.length < offset + len)return;
				const payload = b.slice(offset, offset + len);
				this.buffer = b.slice(offset + len);
				if(opcode === 0x8) {
					this.finish();
					return;
				}
				if(opcode === 0x2 && this.onmessage)this.onmessage({ data: payload.buffer });
			}
		}
	};
}

// a wasm module's current heap; after memory growth a cached view is stale
function heap(module) {
	return new Uint8Array(module.wasmMemory.buffer);
}

// copies bytes into a reusable buffer in a module's heap
function scratch(module) {
	let ptr = 0;
	let size = 0;
	return (bytes)=>{
		if(bytes.length > size) {
			if(ptr)module._free(ptr);
			size = Math.max(bytes.length, 65536);
			ptr = module._malloc(size);
		}
		heap(module).set(bytes, ptr);
		return ptr;
	};
}

// reads a byte stream export (fn (ptr, max)) until it would block
function readAll(module, fn) {
	const size = 65536;
	const ptr = module._malloc(size);
	const chunks = [];
	let total = 0;
	let closed = false;
	try {
		for(;;) {
			const res = fn(ptr, size);
			if(res < 0) {
				closed = true;
				break;
			}
			if(res === 0)break;
			chunks.push(heap(module).slice(ptr, ptr + res));
			total += res;
		}
	} finally {
		module._free(ptr);
	}
	const all = new Uint8Array(total);
	let at = 0;
	chunks.forEach((e)=>{
		all.set(e, at);
		at += e.length;
	});
	return { bytes: all, closed };
}

function loadScript(src) {
	return new Promise((resolve, reject)=>{
		const script = document.createElement('script');
		script.src = src;
		script.onload = resolve;
		script.onerror = ()=>reject(new Error(`failed to load ${src}`));
		document.head.appendChild(script);
	});
}

// broadway.js resolves "socket" next to the page and constructs a WebSocket
async function startBroadwayJs(transport) {
	window.WebSocket = createSocketClass(transport);
	await loadScript('rawinflate.min.js');
	if(typeof window.cmdCreateSurface !== 'function')await loadScript('broadway.js');
	window.connect();
	// Upstream broadway.js reports the browser's size to broadwayd (and
	// starts following resizes) only in start (), which handleCommands ()
	// runs when broadwayd first draws. Until then broadwayd tells every new
	// client the default 1024x768, and GDK then leaves its monitor at 0x0
	// (_gdk_broadway_screen_size_changed () returns early when the size is
	// unchanged). A first client that maps nothing while it has no monitor,
	// such as xfce4-panel started by xfce4-session, would wait forever. So
	// once the socket is open, do what that first command does.
	const socket = window.ws;
	const opened = socket.onopen;
	socket.onopen = function(event) {
		if(opened)opened.call(this, event);
		if(!window.active) {
			window.active = true;
			window.start();
			record(`vibeos-host: browser size ${window.innerWidth}x${window.innerHeight} sent to broadwayd`);
		}
	};
}

globalThis.addEventListener('error', (e)=>record(`vibeos-host: FAIL uncaught ${e.message}`));
globalThis.addEventListener('unhandledrejection', (e)=>record(`vibeos-host: FAIL rejection ${e.reason}`));

globalThis.vibeosBroadway = { record, heap, scratch, readAll, loadScript, startBroadwayJs, createSocketClass };
})();
