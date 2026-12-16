// Native vibeBox shim for v86Session: in the native GTK4 vibebox runtime, the Rust engine
// (vibe-dev + vibe-jit) runs natively without browser Workers or libv86.js. Routing v86/v64
// selections to NativeVmSession prevents stalling on "Loading v86 WASM engine..." and keeps
// src/dos/ out of the UI bundle.
import type { VmConfig } from '../../../../../src/dom/vibebox/model';
import type { VmSession } from '../../../../../src/dom/vibebox/session';
import { NativeVmSession } from './nativeSession';

const X64_ONLY_PRESETS = new Set([
	'vibedos-tiny81',
	'vibedos-tiny10',
	'vibedos-tiny11',
	'vibedos-win10',
	'vibedos-win11',
]);

export function is64BitOnlyV86Preset(vm: Pick<VmConfig, 'presetKey' | 'osFamily' | 'name'>): boolean {
	if (vm.presetKey && X64_ONLY_PRESETS.has(vm.presetKey)) return true;
	return vm.osFamily === 'win81' || vm.osFamily === 'win10' || vm.osFamily === 'win11';
}

export class V86Session extends NativeVmSession {
	constructor(config: VmConfig) {
		super(config, 'rust');
	}
}

export function createV64Session(
	config: VmConfig,
	_deps?: { createFallback?: () => VmSession }
): VmSession {
	return new NativeVmSession(config, 'rust');
}
