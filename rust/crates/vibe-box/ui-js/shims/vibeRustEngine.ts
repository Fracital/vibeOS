// vibeDOS RS natively: the machine runs on a Rust guest thread of the vibebox process
// (nativeSession.ts), and the preset list of states vibe-dev cannot run yet is the page's own.
import type { VmConfig } from '../../../../../src/dom/vibebox/model';
import { NativeVmSession } from './nativeSession';

export { RUST_FALLBACK_PRESETS, VIBE_CORE_WASM_URL, rustEngineFallbackReason } from '../../../../../src/dom/vibebox/vibeRustEngine';

export class VibeRustSession extends NativeVmSession {
	constructor(config: VmConfig) {
		super(config, 'rust');
	}
}
