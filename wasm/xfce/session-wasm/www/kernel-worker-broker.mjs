// A kernel Worker owns the processes, but the page creates their Workers.
// Firefox can stall when a busy Worker constructs another Worker. Only
// startup, errors and termination travel through the page. Each process
// gets a MessagePort straight back to its kernel; pthreads already have
// their own port (pthread-port.js).
export function createKernelWorkerBroker(send) {
	let nextId = 0;
	const workers = new Map();

	function create(url, options = {}, displayName = null) {
		const id = ++nextId;
		const pthread = options.name === 'em-pthread';
		const channel = pthread ? null : new MessageChannel();
		let started = false;
		let stopped = false;
		const worker = {
			onmessage: null,
			onerror: null,
			postMessage(message, transfer = []) {
				if(stopped)return;
				if(!started) {
					started = true;
					const init = channel ? { ...message, kernelPort: channel.port2 } : message;
					send({ type: 'worker-spawn', id, url, options, displayName, init },
						channel ? [...transfer, channel.port2] : transfer);
				} else if(channel) {
					channel.port1.postMessage(message, transfer);
				} else {
					send({ type: 'worker-message', id, message }, transfer);
				}
			},
			terminate() {
				if(stopped)return;
				stopped = true;
				workers.delete(id);
				channel?.port1.close();
				if(!started)channel?.port2.close();
				else send({ type: 'worker-terminate', id });
			}
		};
		if(channel)channel.port1.onmessage = (event)=>worker.onmessage?.(event);
		workers.set(id, worker);
		return worker;
	}

	function receive(message) {
		const worker = workers.get(message.id);
		if(!worker)return;
		if(message.type === 'worker-error') {
			worker.onerror?.({
				message: message.message,
				filename: message.filename,
				lineno: message.lineno,
				preventDefault() {}
			});
		} else if(message.type === 'worker-message')worker.onmessage?.({ data: message.message });
	}

	return {
		create,
		receive,
		close() { for(const worker of workers.values())worker.terminate(); }
	};
}

// spawnDisplay(name, init, onMessage) returns the display host's client.
// Its exit path removes the client from the host and releases selection
// ownership, even if the process was killed instead of exiting itself.
export function createPageWorkerBroker({ send, spawnDisplay, workerFactory = (url, options)=>new Worker(url, options) }) {
	const workers = new Map();
	const close = (id)=>{
		const entry = workers.get(id);
		if(!entry)return;
		workers.delete(id);
		if(entry.client)entry.worker.onmessage?.({ data: { type: 'exit' } });
		else entry.worker.terminate();
	};

	function receive(msg) {
		switch(msg.type) {
		case 'worker-spawn': {
			if(workers.has(msg.id))throw new Error('duplicate kernel worker id ' + msg.id);
			const relay = (message)=>send({ type: 'worker-message', id: msg.id, message });
			const fail = (error)=>send({
				type: 'worker-error', id: msg.id, message: error.message || String(error),
				filename: error.filename, lineno: error.lineno
			});
			let worker;
			try {
				const client = msg.displayName ? spawnDisplay(msg.displayName, msg.init, relay) : null;
				worker = client ? client.worker : workerFactory(msg.url, msg.options);
				workers.set(msg.id, { worker, client });
				const previousError = worker.onerror;
				worker.onerror = (error)=>{
					error.preventDefault?.();
					previousError?.call(worker, error);
					fail(error);
				};
				if(!client) {
					worker.onmessage = (event)=>relay(event.data);
					const transfers = [msg.init.kernelPort, msg.init.port].filter(Boolean);
					worker.postMessage(msg.init, transfers);
				}
			} catch(error) {
				close(msg.id);
				msg.init.kernelPort?.close();
				msg.init.port?.close();
				fail(error);
			}
			break;
		}
		case 'worker-message':
			workers.get(msg.id)?.worker.postMessage(msg.message);
			break;
		case 'worker-terminate':
			close(msg.id);
			break;
		default:
			return false;
		}
		return true;
	}

	return { receive, close: ()=>{ for(const id of workers.keys())close(id); } };
}
