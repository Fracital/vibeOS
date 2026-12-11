// the vibeBox edition of the manager and its engine selection. vibeBox runs a machine on the Rust
// engine (vibe-cpu, vibe-dev, vibe-jit) when its wasm32 build is loaded and on the TypeScript
// vibeDOS engine (src/dos) otherwise, with the same manager, VM list and runtime window either way;
// the vibebox command in rust/crates/vibe-box makes the same choice natively (--engine=rust or
// --engine=legacy). vibeBox (Legacy) always uses the TypeScript engine.

export type VibeBoxEdition = 'native' | 'legacy';

export type VibeBoxEngineId = 'rust' | 'typescript';

export const VIBEBOX_EDITION_LABELS: Record<VibeBoxEdition, string> = {
	native: 'vibeBox',
	legacy: 'vibeBox (Legacy)',
};

export const VIBEBOX_ENGINE_LABELS: Record<VibeBoxEngineId, string> = {
	rust: 'Rust engine (wasm32)',
	typescript: 'TypeScript engine',
};

// flipped to true by the change that ships the wasm32 build of vibe-dev and vibe-cpu and its runner
// module at VIBEBOX_RUST_WASM_URL; until then selection never tries to fetch it
export const VIBEBOX_NATIVE_WASM_READY = false;
export const VIBEBOX_RUST_WASM_URL = '/native/vibebox/vibebox-web.js';

let selected: VibeBoxEngineId | null = null;
let pending: Promise<VibeBoxEngineId> | null = null;

// loads the Rust wasm32 runner once; any failure (not built, 404, instantiate error) falls back to
// the TypeScript engine so a machine always starts
export function selectVibeBoxEngine(): Promise<VibeBoxEngineId> {
	if (selected) return Promise.resolve(selected);
	if (pending) return pending;
	pending = (async (): Promise<VibeBoxEngineId> => {
		if (!VIBEBOX_NATIVE_WASM_READY) return 'typescript';
		try {
			const mod = (await import(/* @vite-ignore */ VIBEBOX_RUST_WASM_URL)) as { ready?: () => Promise<boolean> };
			if (typeof mod.ready === 'function' && (await mod.ready())) return 'rust';
		} catch (err) {
			console.warn('vibeBox: Rust wasm32 engine unavailable, using the TypeScript engine', err);
		}
		return 'typescript';
	})().then((id) => {
		selected = id;
		return id;
	});
	return pending;
}

// the engine a machine of `edition` starts on right now; the native edition reports the TypeScript
// engine until selectVibeBoxEngine has resolved
export function vibeBoxEngineFor(edition: VibeBoxEdition): VibeBoxEngineId {
	return edition === 'native' ? (selected ?? 'typescript') : 'typescript';
}
