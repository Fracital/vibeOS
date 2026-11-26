// vibeOS wasm D-Bus bus in its own Worker (startBusWorker () in
// dbus-wasm-host.mjs starts it). The bus module runs here exactly as it did
// on the page (startProcess () with a local DBusWasmRouter), so its pipe
// syscalls, its JS bridge and GDBusDaemon's threads no longer wait for the
// page's main thread. Messages from the page:
//   { type: 'start', bus, moduleUrl, wasmUrl, name, args, env }
//   { type: 'connect', bus, key, port }  one connection; the port speaks the
//       port protocol of dbus-wasm-host.mjs (ArrayBuffers of stream bytes,
//       then 'eof'). The other end is a page module or a process worker.
//   { type: 'disconnect', key }  the other end is gone without its 'eof'
//       (a process worker was terminated): ends the connection as an 'eof'
//       would, so the bus drops the peer and its names.
// To the page: { type: 'line', stream, text }, { type: 'bus-ready', bus },
// { type: 'exit', code, error }. With start's pthreadUrl (pthread-port.js)
// the page makes the bus module's pthread Workers: 'pthread-worker' and
// 'pthread-terminate' go to the page, 'pthread-error' comes back.
import { DBusWasmRouter, startProcess } from './dbus-wasm-host.mjs';

const router = new DBusWasmRouter();
const ports = new Map();
let pthreadError = null;
let daemon = null;

self.onmessage = async ({ data: m }) => {
	if (m.type === 'start') {
		try {
			if (m.implementation === 'js') {
				const { GDBusDaemon } = await import('./gdbus-daemon.mjs');
				daemon = new GDBusDaemon({
					onError: error => postMessage({ type: 'line', stream: 'stderr', text: String(error.stack ?? error) }),
					services: m.services ?? [],
					dropOnNativeOwner: m.dropOnNativeOwner ?? [],
					onActivate: request => postMessage({ type: 'activate', ...request }),
				});
				router.registerBus(m.bus, (port, onClose, nativePort) => daemon.accept(port, onClose, nativePort));
				postMessage({ type: 'line', stream: 'stdout', text: 'GDBusDaemon (JavaScript) serving wasm:bus=' + m.bus });
				postMessage({ type: 'bus-ready', bus: m.bus });
				return;
			}
			if (m.pthreadUrl) {
				await import(m.pthreadUrl);
				pthreadError = self.vibeosPageThreads((msg, transfer) => postMessage(msg, transfer));
			}
			const factory = (await import(m.moduleUrl)).default;
			const proc = startProcess(factory, {
				router,
				name: m.name,
				wasmUrl: m.wasmUrl,
				args: m.args,
				env: m.env,
				onLine: (who, stream, text) => postMessage({ type: 'line', stream, text }),
			});
			router.whenBus(m.bus).then(() => postMessage({ type: 'bus-ready', bus: m.bus }));
			proc.exited.then((code) => postMessage({ type: 'exit', code }));
		} catch (error) {
			postMessage({ type: 'exit', code: -1, error: String(error?.stack ?? error) });
		}
		return;
	}
	if (m.type === 'activation-services') {
		daemon?.setServices(m.services);
		return;
	}
	if (m.type === 'activation-exit') {
		daemon?.activationFailed(m.name, m.id, m.reason);
		return;
	}
	if (m.type === 'pthread-error') {
		pthreadError?.(m);
		return;
	}
	if (m.type === 'connect') {
		const accept = router.buses.get(m.bus);
		if (!accept) {
			m.port.postMessage('eof');
			m.port.close();
			return;
		}
		ports.set(m.key, m.port);
		accept(m.port, () => ports.delete(m.key), m.nativePort === true);
		return;
	}
	if (m.type === 'disconnect') {
		const port = ports.get(m.key);
		ports.delete(m.key);
		// the bridge's own handler (startProcess attach ()) ignores a second eof
		if (port?.onmessage) port.onmessage({ data: 'eof' });
	}
};
