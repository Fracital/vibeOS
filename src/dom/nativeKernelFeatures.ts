// The new kernel-backed native port behavior is opt-in. Compatibility
// operations (such as lstat) do not activate a port.
export const nativeKernelFeaturesWanted = (
	search = typeof location === 'undefined' ? '' : location.search,
): boolean => {
	const flags = new URLSearchParams(search);
	if (flags.get('native-kernel') === '0') return false;
	return [...flags].some(([key, value]) => key.startsWith('native-') && value === '1');
};
