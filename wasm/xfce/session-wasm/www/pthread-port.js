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

if(self.name === 'em-pthread') {
	self.onmessage = (e)=>{
		const { port, url, module } = e.data;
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
	self.vibeosPageThreads = (post)=>{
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
