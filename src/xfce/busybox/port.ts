// The JS BusyBox is not a service or a CLI of the native shell: it is a
// program image of the session kernel. Selecting this port makes the session
// page load busybox-js.js and route the applets of certified.ts to it
// (wasm/xfce/vibeos-session-wasm/www/vibeos-session.mjs, programImages in
// wasm/xfce/session-wasm/www/proc-kernel.mjs). It owns no program name, so
// sh, vi and every uncertified applet stay busybox.wasm.
import type { NativePortDescriptor } from '../../vgtk/platform';

export const port: NativePortDescriptor = {
	id: 'busybox',
	replaces: [],
	busNames: [],
	startup: 'on-demand',
	start() {
		throw Error('The JS BusyBox runs as a session kernel program image, never as a native port service');
	},
};
