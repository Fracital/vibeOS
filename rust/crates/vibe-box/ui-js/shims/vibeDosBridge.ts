// vibeDOS (the TypeScript engine of src/dos) natively: it runs in a V8 isolate of its own on the
// guest thread (vibebox legacy.rs), behind the same NativeVmSession as the Rust engine.
import type { VmConfig } from '../../../../../src/dom/vibebox/model';
import { NativeVmSession } from './nativeSession';

export class VibeDosSession extends NativeVmSession {
	constructor(config: VmConfig) {
		super(config, 'ts');
	}
}

// the manager's preview and snapshot reads; files under public/ are local natively
export async function fetchCachedSnapshotBytes(url: string, signal?: AbortSignal): Promise<ArrayBuffer | null> {
	try {
		const res = await fetch(url, { signal });
		return res.ok ? await res.arrayBuffer() : null;
	} catch {
		return null;
	}
}

// the page warms its HTTP cache; local files need nothing
export function prefetchSnapshot(_stateImageUrl: string): void {}
