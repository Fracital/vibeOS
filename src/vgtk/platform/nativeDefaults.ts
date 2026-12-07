// JS ports that replace their wasm program unless the page opts out
// (.handoff/js-ports-default-on.md). Kept free of imports so the default
// desktop path can read it without loading the native port runtime.
// native-<id>=0 turns one port off, native-all=0 turns every port off.
// vida, 2026-12-01: every XFCE program runs as its JS port by default, and
// differences from the wasm build are fixed forward rather than hidden behind
// flags ("we should NOT be loading WASM native apps if we are working on JS
// equivalents"). native-<id>=0 still selects the wasm program.
export const defaultNativePorts: readonly string[] = ['panel', 'xfdesktop', 'notifyd', 'taskmanager', 'appfinder', 'xfconfd', 'session', 'settings', 'xfwm4-settings', 'xfdesktop-settings', 'about', 'xfconf-query', 'notifyd-config', 'thunar', 'terminal', 'mousepad', 'fastfetch', 'busybox', 'screenshooter', 'desktop-item-edit'];

// CLI programs a JS port provides that the session build does not package
// as wasm (the xfce4-screenshooter reference is dialog only: Broadway has no
// capture backend). While the port is selected the session kernel's program
// table gets the name (sessionPage.ts) and the root image its
// "#!vibeos-wasm NAME" descriptor in /usr/bin (src/dom/nativeHost.ts), so
// the kernel routes every launch to the port; otherwise the name does not
// exist, as on the wasm default.
export const jsOnlyNativePrograms: Readonly<Record<string, readonly string[]>> = {
	screenshooter: ['xfce4-screenshooter'],
	'desktop-item-edit': ['exo-desktop-item-edit', 'xfce-desktop-item-edit'],
	session: ['xfce4-session-settings'],
	settings: ['xfce4-keyboard-settings', 'xfce4-mouse-settings'],
};

export function jsOnlyProgramsSelected(params: URLSearchParams): string[] {
	return Object.entries(jsOnlyNativePrograms).filter(([id]) => nativePortSelected(params, id)).flatMap(([, names]) => [...names]);
}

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

// Default-on ports that need the kernel-backed page features (native window
// identity, the terminal transport, the system bus): a default port without
// them leaves the default desktop's kernel path as it was. about and
// xfconf-query run as kernel processes and shipped with these features on
// (e16f3585); the session port does not need them, nor does busybox, a
// program image of the session kernel.
export const kernelFeatureDefaultPorts: readonly string[] = ['about', 'xfconf-query', 'taskmanager', 'terminal', 'panel'];

export function kernelFeatureDefaultSelected(params: URLSearchParams): boolean {
	return kernelFeatureDefaultPorts.some(id => nativePortSelected(params, id));
}
