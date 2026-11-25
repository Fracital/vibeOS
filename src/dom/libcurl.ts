// libcurl.js (https://github.com/ading2210/libcurl.js, LGPL v3, vendored in scripts/net/), one copy
// per page. The script declares `const libcurl` at the top level of a classic script: that is a
// global lexical binding, not a property of window, so window.libcurl stays undefined ("libcurl
// transport is missing" in the Emulator), and a second copy of the script throws a redeclaration
// SyntaxError. index.astro loads it before the desktop; loadCurl () reads the binding by name and
// appends the script only on a page that has run no copy of it (the embedded desktop's host page,
// or a page whose script tag failed to load).
import { assetUrl } from './types';

export type CurlTransport = {
	load_wasm(path: string): Promise<void>;
	set_websocket(url: string): void;
	fetch(url: string, options?: RequestInit): Promise<Response>;
};

// the transport, null when no copy of the script ran, 'broken' when one threw before its const was
// initialized: the name then stays in its temporal dead zone, typeof throws, and another copy
// would only throw the redeclaration error. The name is read by an indirect eval of a string:
// the protected build (tooling/protect-build.mjs) renames a bare `libcurl` in this module, which
// then never finds the binding and appended a second copy of the script
const lookup = 'typeof libcurl === "undefined" || libcurl == null ? null : libcurl';
const binding = (): CurlTransport | null | 'broken' => {
	try {
		return (0, eval)(lookup) as CurlTransport | null;
	} catch {
		return 'broken';
	}
};

let appended: Promise<void> | null = null;

export const loadCurl = async (): Promise<CurlTransport> => {
	let curl = binding();
	if (curl === null) {
		appended ??= new Promise<void>((resolve, reject) => {
			const script = document.createElement('script');
			script.src = assetUrl('/scripts/net/libcurl.js');
			script.onload = () => resolve();
			script.onerror = () => reject(new Error(`Could not load ${script.src}`));
			document.head.appendChild(script);
		}).catch((error: unknown) => {
			// a failed download ran nothing, so a later call may append it again
			appended = null;
			throw error;
		});
		await appended;
		curl = binding();
	}
	if (curl === null || curl === 'broken') throw new Error('libcurl.js ran without defining its libcurl transport');
	return curl;
};
