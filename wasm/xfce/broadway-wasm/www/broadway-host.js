// vibeOS host for upstream GTK Broadway compiled to one wasm32 module.
//
// The module holds the GTK application and broadwayd. Its main () runs
// gtk_main (); whenever GLib has nothing ready, the host's poll function
// suspends the wasm stack (Asyncify) through sleep () below, and the page
// returns to the browser event loop until a GLib timeout is due or
// broadway.js sends input. Nothing here runs on a timer of its own.
(()=>{
'use strict';

const { record, scratch, readAll, startBroadwayJs } = window.vibeosBroadway;
let gtk = null;
let socket = null;
let toHeap = null;

// the wasm side of the main loop: sleep (ms) suspends, wake () resumes
const host = {
	waiter: null,
	timer: 0,
	pending: false,
	sleeps: 0,
	sleep(ms) {
		drain();
		this.sleeps++;
		if(this.pending) {
			this.pending = false;
			return Promise.resolve(0);
		}
		return new Promise((resolve)=>{
			this.waiter = resolve;
			if(ms >= 0)this.timer = setTimeout(()=>this.wake(), ms);
		});
	},
	wake() {
		if(this.timer)clearTimeout(this.timer);
		this.timer = 0;
		const waiter = this.waiter;
		this.waiter = null;
		if(waiter) {
			waiter(0);
			// runs once GTK sleeps again or main () has returned: requests
			// GTK sent last (a destroyed window, say) still reach the browser
			setTimeout(settle, 0);
		} else {
			this.pending = true;
		}
	}
};

function settle() {
	if(gtk == null)return;
	gtk._broadway_wasm_pump_daemon();
	drain();
}

// daemon output for broadway.js
function drain() {
	if(gtk == null || socket == null)return;
	const got = readAll(gtk, (ptr, max)=>gtk._broadway_wasm_browser_recv(ptr, max));
	if(got.bytes.length > 0 || got.closed)socket.deliver(got.bytes, got.closed);
}

const transport = {
	connect(s) {
		socket = s;
		const res = gtk._broadway_wasm_browser_connect();
		if(res < 0)throw new Error(`broadway_wasm_browser_connect failed: ${res}`);
	},
	send(bytes) {
		const res = gtk._broadway_wasm_browser_send(toHeap(bytes), bytes.length);
		if(res < 0)throw new Error(`broadway stream send failed: ${res}`);
		drain();
		// the daemon may have queued events for GTK: resume its main loop
		host.wake();
	},
	close(s) {
		if(socket !== s)return;
		gtk._broadway_wasm_browser_close();
		socket = null;
	}
};

async function start() {
	if(!crossOriginIsolated)record('vibeos-host: warning, page is not cross-origin isolated');
	await window.vibeosBroadway.loadScript('gtk-broadway.js');
	const query = new URLSearchParams(location.search);
	gtk = await window.createGtkBroadway({
		broadwayHost: host,
		// ?gdk_debug=events and ?gtk_debug=... reach GDK/GTK's own debug output
		preRun: [(m)=>{
			if(query.has('gdk_debug'))m.ENV.GDK_DEBUG = query.get('gdk_debug');
			if(query.has('gtk_debug'))m.ENV.GTK_DEBUG = query.get('gtk_debug');
		}],
		print: (text)=>record(text),
		printErr: (text)=>record(`stderr: ${text}`)
	});
	toHeap = scratch(gtk);
	window.vibeosGtk = gtk;
	window.vibeosGtkHost = host;
	record('vibeos-host: wasm module ready, main () is in gtk_main ()');
	await startBroadwayJs(transport);
}

start().catch((err)=>record(`vibeos-host: FAIL start ${err && err.stack ? err.stack : err}`));
})();
