// Registration crosses the page/kernel RPC. Each accepted ICE stream is a
// transferable port from the kernel directly to the native session host.
// The page never parses ICE or waits on an Atomics mailbox.
export function createKernelIceService(kernel) {
	const listeners = new Map();

	function register(path, port) {
		if(listeners.has(path)) {
			port.close();
			throw new Error('ICE listener already exists: ' + path);
		}
		let off;
		const close = ()=>{
			if(listeners.get(path) !== close)return;
			listeners.delete(path);
			off();
			port.close();
		};
		try {
			off = kernel.listenNativeIce(path, (connection)=>{
				port.postMessage({ type: 'accept', connection }, [connection.port]);
			});
		} catch(error) {
			port.close();
			throw error;
		}
		listeners.set(path, close);
		port.onmessage = ({ data })=>{ if(data?.type === 'close')close(); };
		port.onmessageerror = close;
		return true;
	}

	return {
		handlers: { listenNativeIce: register },
		close() { for(const off of listeners.values())off(); }
	};
}

export function createPageIceClient(rpc) {
	const listeners = new Set();
	let closed = false;

	async function listenNativeIce(path, accept) {
		if(closed)throw new Error('kernel ICE client is closed');
		const { port1, port2 } = new MessageChannel();
		let stopped = false;
		const off = ()=>{
			if(stopped)return;
			stopped = true;
			listeners.delete(off);
			// Ordered after registration even if the RPC reply is lost.
			port1.postMessage({ type: 'close' });
			port1.close();
		};
		listeners.add(off);
		port1.onmessage = ({ data })=>{
			if(data?.type !== 'accept')return;
			const connection = data.connection;
			if(stopped) {
				connection.port.postMessage({ type: 'close' });
				connection.port.close();
				return;
			}
			try {
				accept(connection);
			} catch {
				connection.port.postMessage({ type: 'close' });
				connection.port.close();
			}
		};
		port1.onmessageerror = off;
		try {
			await rpc.call('listenNativeIce', [path, port2], [port2]);
			if(stopped)throw new Error('kernel ICE client is closed');
			return off;
		} catch(error) {
			off();
			port2.close();
			throw error;
		}
	}

	return {
		listenNativeIce,
		close() {
			closed = true;
			for(const off of listeners)off();
		}
	};
}
