// vibeOS: one GTK application module per Web Worker, like one process.
//
// The worker loads gtk-client.js (GDK client and application, no daemon)
// and runs its main (), which blocks in gtk_main () until the application
// quits. The Broadway byte stream to broadwayd leaves through postMessage;
// bytes from broadwayd arrive in a ring inside this module's shared linear
// memory, so main () can sleep with Atomics.wait and still be woken.
'use strict';

self.onmessage = (e)=>{
	const { args, env } = e.data;
	self.onmessage = null;
	importScripts('gtk-client.js');
	const host = {
		open(stream, ring, cap, bell, memory) {
			postMessage({ type: 'open', stream, ring, cap, bell, memory });
		},
		send(stream, bytes) {
			postMessage({ type: 'data', stream, bytes }, [bytes.buffer]);
		},
		shmPublish(name, ptr, size) {
			postMessage({ type: 'shm', name, ptr, size });
		},
		shmForget(name) {
			postMessage({ type: 'shmforget', name });
		}
	};
	self.createGtkClient({
		arguments: args,
		// pthread workers must load the module, not this file
		mainScriptUrlOrBlob: 'gtk-client.js',
		broadwayHost: host,
		preRun: [(m)=>Object.assign(m.ENV, env || {})],
		print: (text)=>postMessage({ type: 'log', text }),
		printErr: (text)=>postMessage({ type: 'log', text: `stderr: ${text}` }),
		onAbort: (what)=>postMessage({ type: 'log', text: `vibeos-host: FAIL abort ${what}` })
	}).then(
		// the factory resolves once main () has returned
		()=>postMessage({ type: 'exit' }),
		(err)=>postMessage({ type: 'log', text: `vibeos-host: FAIL client ${err && err.stack ? err.stack : err}` })
	);
};
