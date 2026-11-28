// JS ports that replace their wasm program unless the page opts out
// (.handoff/js-ports-default-on.md). Kept free of imports so the default
// desktop path can read it without loading the native port runtime.
// native-<id>=0 turns one port off, native-all=0 turns every port off.
export const defaultNativePorts: readonly string[] = ['about', 'xfconf-query'];

export function nativePortSelected(params: URLSearchParams, id: string): boolean {
	return (params.get('native-' + id) ?? params.get('native-all') ?? (defaultNativePorts.includes(id) ? '1' : null)) === '1';
}

// A default-on port the build lacks is skipped; an explicit request still
// fails loudly, so a missing port is never silently ignored.
export function nativePortExplicit(params: URLSearchParams, id: string): boolean {
	return params.has('native-' + id) || params.has('native-all');
}

export function defaultNativePortSelected(params: URLSearchParams): boolean {
	return defaultNativePorts.some(id => nativePortSelected(params, id));
}
