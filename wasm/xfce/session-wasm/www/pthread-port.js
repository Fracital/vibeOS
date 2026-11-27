// vibeOS: the pthread Workers of a process are made by the page, not by
// the process.
//
// Firefox 153.7.0esr driven over WebDriver BiDi can block forever in a
// Worker's own `new Worker ()` when the host is under heavy CPU load: the
// process worker stops inside Emscripten's PThread.init (), which makes the
// program's pool of 8 pthread Workers before main (), and the program never
// starts, while the page's thread still makes a Worker in a few ms. One
// stuck xfce4-panel, xfdesktop, xfconfd or bus pool is a desktop that never
// comes up. So no process worker makes a Worker. This file has two roles:
//
//  - Loaded into a process worker (proc-worker.js) or the bus Worker
//    (dbus-wasm-bus-worker.mjs), it defines vibeosPageThreads (post). That
//    replaces self.Worker with a stand-in which keeps one end of a
//    MessageChannel and sends the other to the page as
//      { type: 'pthread-worker', id, url, module, port }
//    The page makes a Worker of this file named 'em-pthread' and passes
//    the port on. terminate () sends { type: 'pthread-terminate', id }.
//    The page reports the Worker's errors back as
//      { type: 'pthread-error', id, message, filename, lineno }
//    which the process hands to the function vibeosPageThreads () returns.
//  - As the script of a Worker named 'em-pthread', it waits for the port
//    and the program script, points postMessage and onmessage at the port
//    and loads the script (importScripts, or import () for an ES module),
//    which then runs as Emscripten's pthread worker.
//
// Emscripten's main thread uses only postMessage, onmessage, onerror and
// terminate of its Workers, and a pthread only postMessage and onmessage of
// its scope. Shared memory and compiled modules go over the port as they go
// over a Worker, since all of it stays in the page's agent cluster.
'use strict';

// Emscripten 7.0.1's external-zoneinfo libc implements localtime, mktime
// and tzset via JavaScript Date, ignoring TZ and /etc/localtime. Each
// process and its pthreads have their own isolated global realm. Virtualize
// only the local-time Date operations in those realms when UTC is requested;
// epoch time, UTC methods, and the browser/page's clock are unchanged.
// The full session explicitly supplies a system zone; legacy workers and
// bus/display helper realms without one retain their original Date.
function installGuestUtcClock(timeZone) {
	if(!['UTC', 'UTC0', 'Etc/UTC', 'GMT', 'GMT0', 'Etc/GMT', ''].includes(timeZone))return;
	const BrowserDate = self.Date;
	class GuestDate extends BrowserDate {
		constructor(...args) {
			super(...(args.length > 1 ? [BrowserDate.UTC(...args)] : args));
		}
		getTimezoneOffset() { return Number.isNaN(this.getTime()) ? NaN : 0; }
		getYear() { return this.getUTCFullYear() - 1900; }
		setYear(year) {
			year = Number(year);
			if(Number.isNaN(year))return this.setTime(NaN);
			year = Math.trunc(year);
			return this.setUTCFullYear(year >= 0 && year <= 99 ? 1900 + year : year);
		}
	}
	for(const part of ['FullYear', 'Month', 'Date', 'Day', 'Hours', 'Minutes', 'Seconds', 'Milliseconds']) {
		GuestDate.prototype['get' + part] = BrowserDate.prototype['getUTC' + part];
		if(part !== 'Day')GuestDate.prototype['set' + part] = BrowserDate.prototype['setUTC' + part];
	}
	// Emscripten uses numeric Date constructors. Keep Date() callable as
	// well, and make the local formatting methods use this realm's zone.
	GuestDate.prototype.toString = function() { return this.toUTCString(); };
	for(const method of ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString']) {
		GuestDate.prototype[method] = function(locale, options) {
			return BrowserDate.prototype[method].call(this, locale, { ...options, timeZone: options?.timeZone ?? 'UTC' });
		};
	}
	self.Date = new Proxy(GuestDate, {
		apply() { return new GuestDate().toString(); }
	});
}

if(self.name === 'em-pthread') {
	self.onmessage = (e)=>{
		const { port, url, module, timeZone } = e.data;
		installGuestUtcClock(timeZone);
		self.onmessage = null;
		self.postMessage = (msg, transfer)=>port.postMessage(msg, transfer || []);
		Object.defineProperty(self, 'onmessage', {
			configurable: true,
			get: ()=>port.onmessage,
			set: (handler)=>{
				port.onmessage = handler;
			}
		});
		// a failed import is a rejection, which reaches nobody; thrown from
		// a task it is the Worker's error event, as a failed importScripts is
		if(module)import(url).catch((err)=>setTimeout(()=>{
			throw err;
		}));
		else importScripts(url);
	};
} else {
	self.vibeosPageThreads = (post, timeZone)=>{
		installGuestUtcClock(timeZone);
		const threads = new Map();
		let nextId = 0;
		class PageWorker {
			constructor(url, options = {}) {
				const channel = new MessageChannel();
				this.id = ++nextId;
				this.port = channel.port1;
				this.onerror = null;
				this.pthread=0;
				threads.set(this.id, this);
				post({
					type: 'pthread-worker',
					id: this.id,
					url: new URL(String(url), self.location.href).href,
					module: options.type === 'module',
					timeZone,
					port: channel.port2
				}, [channel.port2]);
			}
			get onmessage() {
				return this.port.onmessage;
			}
			set onmessage(handler) {
				this.port.onmessage = event=>{
					const msg=event.data;
					// Emscripten 7.0.1: CMD_CLEANUP_THREAD=6 and CMD_MARK_AS_FINISHED=7.
					if((msg?.cmd===6||msg?.cmd===7)&&msg.thread){
						for(const t of threads.values())if(t.pthread===msg.thread){
							t.pthread=0;post({type:'pthread-active',id:t.id,active:false});break;
						}
					}
					handler?.(event);
				};
			}
			postMessage(msg, transfer) {
				if(msg?.cmd===2&&msg.pthread_ptr){this.pthread=msg.pthread_ptr;post({type:'pthread-active',id:this.id,active:true});}
				this.port.postMessage(msg, Array.isArray(transfer) ? transfer : transfer?.transfer || []);
			}
			terminate() {
				if(!threads.delete(this.id))return;
				this.port.close();
				post({ type: 'pthread-terminate', id: this.id });
			}
		}
		self.Worker = PageWorker;
		return (msg)=>{
			const worker = threads.get(msg.id);
			if(!worker || !worker.onerror)return;
			// Emscripten's handler logs the event and throws it again. A plain
			// object reached the console as "uncaught exception: [object
			// Object]" (Firefox) when a pthread failed; an Error keeps the
			// pthread's message (a RuntimeError of the wasm) and its stack.
			const error = new Error(msg.message || 'a pthread of this process failed');
			error.filename = msg.filename;
			error.lineno = msg.lineno;
			worker.onerror(error);
		};
	};
}
