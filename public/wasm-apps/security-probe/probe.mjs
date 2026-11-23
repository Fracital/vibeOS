// Test-only app loaded through the real WebAssembly package sandbox.
// It reports origin and CSP results through the app's existing log bridge.
export async function mount(api) {
	let parentBlocked = false;
	try {
		void parent.document.body;
	} catch {
		parentBlocked = true;
	}
	let outboundAllowed = false;
	let outboundError = '';
	try {
		await fetch('https://example.com/vibeos-csp-probe', { mode: 'no-cors' });
		outboundAllowed = true;
	} catch (error) {
		outboundError = error instanceof Error ? error.name : String(error);
	}
	api.log(
		'VIBEOS_SECURITY_PROBE ' +
			JSON.stringify({
				// location.origin describes the document URL, even when the
				// sandboxed document's effective security origin is opaque.
				urlOrigin: location.origin,
				securityOrigin: self.origin,
				parentBlocked,
				outboundAllowed,
				outboundError,
			})
	);
}
