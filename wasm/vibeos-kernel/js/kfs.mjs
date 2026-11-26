// The page's side of the C kernel's filesystem: starts kfs-worker.mjs (the C
// code) and opfs-worker.mjs (its OPFS calls) and joins them with a
// MessageChannel. native-fs.mjs serves native programs from it.
//
//   const kfs = await startKernelFs({ module: new URL('../build/vibeos-kfs.mjs', import.meta.url).href });
//   await kfs.call('mount', '', 'vibeos-guest-fs');
//   const reply = await kfs.call('request', pid, op, a, b, payload);
//
// wasm is the URL of vibeos-kfs.wasm when it is not next to the module (a
// bundled build), state a SharedArrayBuffer of three int32 for the worker to
// keep current (kfs-worker.mjs says what they hold). The worker URLs are
// written out so a bundler finds and bundles both workers.
//
// The page must be cross-origin isolated (COOP same-origin, COEP
// require-corp or credentialless), or SharedArrayBuffer is missing.
//
// Nothing here calls navigator.storage.persist () or waits on any storage
// permission: in Firefox that promise stays pending until the user answers
// a prompt. OPFS works without persistence; the browser may only evict it
// under storage pressure. persistTrap (for the conformance test) replaces
// persist () in both workers with one that never answers and counts calls.
// lateNotify (conformance run L) holds back each answer's notify, the timing
// a loaded host gives that once made a call take the previous call's answer.

export const startKernelFs = async ({ module, wasm = null, state = null, persistTrap = false, lateNotify = false }) => {
	if (typeof SharedArrayBuffer === 'undefined' || !self.crossOriginIsolated)
		throw new Error('the C kernel filesystem needs a cross-origin isolated page');
	const kfs = new Worker(new URL('./kfs-worker.mjs', import.meta.url), { type: 'module', name: 'vibeos-kfs' });
	const opfs = new Worker(new URL('./opfs-worker.mjs', import.meta.url), { type: 'module', name: 'vibeos-kfs-opfs' });
	const channel = new MessageChannel();
	opfs.postMessage({ port: channel.port2, persistTrap, lateNotify }, [channel.port2]);
	const waiting = new Map();
	let next = 1;
	let failure = null;
	let rejectReady;
	const fail = (error) => {
		if (failure) return;
		failure = error instanceof Error ? error : new Error(String(error));
		rejectReady?.(failure);
		for (const task of waiting.values()) task.reject(failure);
		waiting.clear();
		// A dead C worker may have held the OPFS Web Lock. End both.
		kfs.terminate();
		opfs.terminate();
	};
	const ready = new Promise((resolve, reject) => {
		rejectReady = reject;
		kfs.onmessage = ({ data }) => {
			if ('ready' in data) {
				if (data.ready) resolve();
				else fail(new Error(data.error));
				return;
			}
			const task = waiting.get(data.id);
			if (!task) return;
			waiting.delete(data.id);
			if ('error' in data) task.reject(Object.assign(new Error(data.error), data.code ? { code: data.code, errno: data.errno } : {}));
			else task.resolve(data.result);
		};
	});
	for (const worker of [kfs, opfs]) {
		worker.onerror = (event) => {
			event.preventDefault?.();
			fail(new Error(worker === kfs ? 'C fs worker: ' + event.message : 'OPFS worker: ' + event.message));
		};
		worker.onmessageerror = () => fail(new Error('C fs worker message could not be decoded'));
	}
	kfs.postMessage({ init: { port: channel.port1, module, wasm, state, persistTrap, lateNotify } }, [channel.port1]);
	await ready;
	return {
		call: (name, ...args) =>
			new Promise((resolve, reject) => {
				if (failure) return reject(failure);
				const id = next++;
				waiting.set(id, { resolve, reject, name });
				try { kfs.postMessage({ id, call: name, args }); }
				catch (error) { waiting.delete(id); reject(error); }
			}),
		pending: () => [...waiting].map(([id, task]) => ({ id, call: task.name })),
		terminate: () => fail(new Error('C fs server terminated')),
	};
};
