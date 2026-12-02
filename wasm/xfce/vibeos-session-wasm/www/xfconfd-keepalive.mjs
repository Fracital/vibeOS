// Stopgap: keeps the session's wasm xfconfd from quitting when idle.
//
// xfconfd quits after 300 s without a method call
// (xfconf-lifecycle-manager.c SHUTDOWN_TIMEOUT_SECONDS; PropertyChanged
// subscriptions do not count). On a real desktop the next xfconf call starts
// it again through D-Bus activation (org.xfce.Xfconf.service). The default
// session bus here is GLib's GDBusDaemon, which has no activation, so a
// native desktop left idle for 5 minutes lost xfconfd for good and every later
// xfconf-query read an empty channel (live 0ee69f05, 2026-12-02). The page
// calls ListChannels every 240 s instead, which re-arms that timer.
//
// Remove this once the JS GDBusDaemon (gdbus-daemon.mjs, which activates
// services) is the default session bus and activation restarts xfconfd.
export const XFCONFD_KEEPALIVE_MS = 240000;

const XFCONF = 'org.xfce.Xfconf';

// connect() opens a D-Bus peer ({ call(message) }) on the first tick, so the
// boot pays nothing; exited resolves when xfconfd is reaped, which stops the
// timer. Returns stop().
export function keepXfconfdAlive({ connect, exited, onError, interval = XFCONFD_KEEPALIVE_MS, timers = globalThis }) {
	let stopped = false;
	let peer;
	const tick = async () => {
		// a failed connect is tried again on the next tick
		peer ??= Promise.resolve().then(connect).catch(error => { peer = undefined; throw error; });
		const client = await peer;
		if (stopped) return;
		await client.call({ destination: XFCONF, path: '/org/xfce/Xfconf', interface: XFCONF, member: 'ListChannels' });
	};
	const timer = timers.setInterval(() => {
		if (stopped) return;
		tick().catch(error => { if (!stopped) onError?.(error); });
	}, interval);
	const stop = () => {
		if (stopped) return;
		stopped = true;
		timers.clearInterval(timer);
		void peer?.then(client => client.close?.(), () => {});
		peer = undefined;
	};
	void Promise.resolve(exited).then(stop, stop);
	return stop;
}
