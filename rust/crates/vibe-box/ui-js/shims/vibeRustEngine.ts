// vibeDOS RS natively: the machine runs on a Rust guest thread of the vibebox process
// (nativeSession.ts). Keep the fallback policy inline so the native UI bundle does not drag in
// browser Worker/WASM/src/dos modules.
import { vibeBoxStore, type VmConfig } from '../../../../../src/dom/vibebox/model';
import { NativeVmSession } from './nativeSession';

export const VIBE_CORE_WASM_URL = '/vibedos-wasm/vibe-core.wasm';

// Presets that currently fall back to the legacy TypeScript engine in V8 on native vibeBox.
// Windows 8.1 (tiny81) bugchecks at ~22M instructions on Rust vibe-cpu, while V8 legacy runs it cleanly.
export const RUST_FALLBACK_PRESETS: ReadonlyMap<string, string> = new Map<string, string>([
	['vibedos-tiny81', 'Windows 8.1 x64 uses the legacy V8 engine until the Rust x64 bugcheck is fixed'],
]);

function isVextUrl(url: string | undefined): boolean {
	return Boolean(url && /\.vext(\.br)?($|[?#])/i.test(url));
}

export function rustEngineFallbackReason(vm: VmConfig, options?: { cold?: boolean }): string | null {
	if (options?.cold) return 'cold boot requested, and vibeDOS RS only resumes saved states';
	if (vm.bootMenu) return 'the boot menu is on, and vibeDOS RS only resumes saved states';
	if (!vm.stateImageUrl) return 'the VM has no saved state, and vibeDOS RS has no cold boot yet';
	if (vibeBoxStore.isSavedStateDiscarded(vm.id)) return 'the saved state was discarded, and vibeDOS RS has no cold boot yet';
	if (
		vm.storage.hda?.source === 'remote' &&
		Boolean(vm.storage.hda.useParts) &&
		!isVextUrl(vm.storage.hda.url)
	) {
		return 'partfile-streamed remote disk runs on the legacy TypeScript engine';
	}
	const preset = vm.presetKey ? RUST_FALLBACK_PRESETS.get(vm.presetKey) : undefined;
	if (preset) return preset;
	return null;
}

export class VibeRustSession extends NativeVmSession {
	constructor(config: VmConfig) {
		super(config, 'rust');
	}
}
