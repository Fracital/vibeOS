// Control RPC between the session page and its process kernel Worker.
// Ordinary calls are asynchronous. A few existing kernel operations need
// immediate host answers (allocPid, fs.hold, hostSignal). Only the kernel
// Worker may wait on the synchronous reply buffer. The page never waits.
const transferTag = Symbol('transfer');
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const WAITING = 0, READY = 1, CANCELLED = 2, SERVING = 3;
const HEADER = 8;

export const rpcTransfer = (value, transfer)=>({ [transferTag]: true, value, transfer });

export function createKernelRpc(send, handlers = {}, { synchronous = false, timeout = 15000, syncBytes = 1024 * 1024 } = {}) {
	let next = 0;
	let closed = false;
	const pending = new Map();

	function invoke(name, args) {
		if(!Object.hasOwn(handlers, name) || typeof handlers[name] !== 'function')
			throw new Error('unknown kernel RPC ' + name);
		return handlers[name](...args);
	}

	function call(name, args = [], transfer = [], deadline = timeout) {
		if(closed)return Promise.reject(new Error('kernel RPC is closed'));
		const id = ++next;
		return new Promise((resolve, reject)=>{
			const timer = deadline == null ? null : setTimeout(()=>{
				pending.delete(id);
				reject(new Error('kernel RPC timed out: ' + name));
			}, deadline);
			pending.set(id, { resolve, reject, timer });
			try {
				send({ type: 'rpc-call', id, name, args }, transfer);
			} catch(error) {
				clearTimeout(timer);
				pending.delete(id);
				reject(error);
			}
		});
	}

	function sync(name, args = []) {
		if(!synchronous || typeof window !== 'undefined')throw new Error('synchronous kernel RPC is Worker-only');
		if(closed)throw new Error('kernel RPC is closed');
		const buffer = new SharedArrayBuffer(HEADER + syncBytes);
		const state = new Int32Array(buffer, 0, 2);
		send({ type: 'rpc-sync', name, args, buffer });
		const result = Atomics.wait(state, 0, WAITING, timeout);
		// the service marks SERVING before running a synchronous operation;
		// if it already started, allow it to finish within the same bound.
		if(Atomics.load(state, 0) === SERVING)Atomics.wait(state, 0, SERVING, timeout);
		if(Atomics.load(state, 0) !== READY) {
			Atomics.compareExchange(state, 0, WAITING, CANCELLED);
			throw new Error('synchronous kernel RPC timed out: ' + name + ' (' + result + ')');
		}
		const reply = JSON.parse(decoder.decode(new Uint8Array(buffer, HEADER, Atomics.load(state, 1)).slice()));
		if(!reply.ok)throw new Error(reply.error);
		return reply.value;
	}

	function answerSync(msg) {
		const state = new Int32Array(msg.buffer, 0, 2);
		if(Atomics.compareExchange(state, 0, WAITING, SERVING) !== WAITING)return;
		const body = new Uint8Array(msg.buffer, HEADER);
		let reply;
		try {
			const value = invoke(msg.name, msg.args);
			if(value && typeof value.then === 'function')throw new Error('async handler in synchronous RPC: ' + msg.name);
			reply = encoder.encode(JSON.stringify({ ok: true, value }));
			if(reply.length > body.length)throw new Error('synchronous kernel RPC reply too large: ' + msg.name);
		} catch(error) {
			reply = encoder.encode(JSON.stringify({ ok: false, error: String(error.message || error) }));
			if(reply.length > body.length)reply = encoder.encode('{"ok":false,"error":"RPC reply too large"}');
		}
		body.set(reply);
		Atomics.store(state, 1, reply.length);
		Atomics.store(state, 0, READY);
		Atomics.notify(state, 0);
	}

	async function answer(msg) {
		try {
			const result = await invoke(msg.name, msg.args);
			const value = result?.[transferTag] ? result.value : result;
			send({ type: 'rpc-result', id: msg.id, value }, result?.[transferTag] ? result.transfer : []);
		} catch(error) {
			send({ type: 'rpc-result', id: msg.id, error: String(error.message || error) });
		}
	}

	function receive(msg) {
		switch(msg.type) {
		case 'rpc-call':
			void answer(msg);
			break;
		case 'rpc-sync':
			answerSync(msg);
			break;
		case 'rpc-result': {
			const request = pending.get(msg.id);
			if(!request)return true;
			pending.delete(msg.id);
			clearTimeout(request.timer);
			if(msg.error !== undefined)request.reject(new Error(msg.error));
			else request.resolve(msg.value);
			break;
		}
		default:
			return false;
		}
		return true;
	}

	function close() {
		closed = true;
		for(const { reject, timer } of pending.values()) {
			clearTimeout(timer);
			reject(new Error('kernel RPC is closed'));
		}
		pending.clear();
	}

	return { call, sync, receive, close };
}
