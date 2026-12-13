// Lazy loader isolating legacy 16-bit DOS MZ/COM execution from active Rust/Win32 paths.
export function loadLegacyDosMachine() {
	return import('../../dos/vibeDos');
}
