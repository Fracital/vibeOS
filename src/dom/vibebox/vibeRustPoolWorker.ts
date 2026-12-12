// One thread of vibe-core's rayon pool (rust/crates/vibe-dev/src/pool.rs), started by vibeRustWorker.ts
// before the pool exists. The first message instantiates the threaded module on the machine's shared
// memory and sets up this thread's stack and TLS; the second carries the handle rayon's spawn handler
// produced, and runs the worker loop, which returns only when the pool shuts down.
import type { RustPoolSetup } from './vibeRustProtocol';

interface PoolExports {
	__stack_pointer: WebAssembly.Global;
	__wasm_init_tls(tls: number): void;
	vibe_pool_worker(handle: number): void;
}

let x: PoolExports | null = null;

self.onmessage = async (ev: MessageEvent<RustPoolSetup | { handle: number }>): Promise<void> => {
	try {
		if ('handle' in ev.data) {
			if (!x) throw new Error('handle before setup');
			self.postMessage({ type: 'ready' });
			x.vibe_pool_worker(ev.data.handle);
			return;
		}
		const { module, memory, stackTop, tls } = ev.data;
		const instance = await WebAssembly.instantiate(module, {
			env: {
				memory,
				vibe_host_now_ms: () => performance.now(),
				vibe_host_wall_ms: () => Date.now(),
				// disks belong to the machine thread; a pool thread reading one is a bug, not zeros
				vibe_host_disk_read: () => {
					throw new Error('vibe-core pool worker cannot read disks');
				},
				vibe_spawn_worker: () => {
					throw new Error('vibe-core pool worker cannot spawn workers');
				},
			},
		});
		x = instance.exports as unknown as PoolExports;
		x.__stack_pointer.value = stackTop;
		x.__wasm_init_tls(tls);
		self.postMessage({ type: 'instantiated' });
	} catch (err) {
		self.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
	}
};
