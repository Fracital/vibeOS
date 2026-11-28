import { kernelFeatureDefaultSelected } from '../vgtk/platform/nativeDefaults';
// Kernel-backed native port behavior follows the selected ports: an explicit
// native-<id>=1, or a default-on port that needs it and the page did not turn
// off. Compatibility operations (such as lstat) do not activate a port.
export const nativeKernelFeaturesWanted = (
	search = typeof location === 'undefined' ? '' : location.search,
): boolean => {
	const flags = new URLSearchParams(search);
	if (flags.get('native-kernel') === '0') return false;
	return [...flags].some(([key, value]) => key.startsWith('native-') && value === '1') || kernelFeatureDefaultSelected(flags);
};
