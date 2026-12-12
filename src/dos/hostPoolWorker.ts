// One host pool thread (see hostPool.ts). After the init message it never returns to its event
// loop: it runs jobs and sleeps in Atomics.wait, and only posts a word to the owner when a job
// finishes so the owner's promises resolve.

import { brotliDecode } from './brotliDecode';
import { HostPoolCore, type HostPoolHandler, type HostPoolWorkerInit } from './hostPool';
import { peIconPoolJob } from './hostPoolPeIcon';

// in HOST_POOL_KINDS order
export const HOST_POOL_HANDLERS: readonly HostPoolHandler[] = [
	(input) => input,
	(input) => brotliDecode(input),
	peIconPoolJob,
];

export function runHostPoolWorker(
	init: HostPoolWorkerInit,
	post: (m: unknown) => void,
	handlers: readonly HostPoolHandler[] = HOST_POOL_HANDLERS,
): void {
	const core = new HostPoolCore(init.layout);
	core.workerLoop(init.index, handlers, () => post({ type: 'host-pool-done' }));
}

const scope = globalThis as unknown as {
	postMessage?: (m: unknown) => void;
	onmessage: ((ev: { data: HostPoolWorkerInit }) => void) | null;
	document?: unknown;
};

if (typeof scope.postMessage === 'function' && scope.document === undefined) {
	scope.onmessage = (ev) => {
		if (ev.data?.type !== 'host-pool-init') return;
		scope.onmessage = null;
		runHostPoolWorker(ev.data, (m) => scope.postMessage!(m));
	};
}
