// Read-only application security smoke in one disposable Chromium CDP tab.
// Existing browser tabs and user app registrations are never modified.
import assert from 'node:assert/strict';
import WebSocket from 'ws';

const origin = process.env.VIBEOS_TEST_URL ?? 'http://127.0.0.1:4342/';
const port = Number(process.env.VIBEOS_CDP_PORT ?? 9357);
const storageKey = 'vibeos.wasm.apps.v1';
const cdp = 'http://127.0.0.1:' + port;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let page;
let socket;
let initialStorage;
let nextId = 0;
const pending = new Map();
const contexts = new Map();
const childSessions = new Map();
const failures = [];
const unverified = [];
const send = (method, params = {}, sessionId) =>
	new Promise((resolve, reject) => {
		const id = ++nextId;
		const timeout = setTimeout(() => {
			pending.delete(id);
			reject(Error('CDP command timed out: ' + method));
		}, 30000);
		pending.set(id, {
			resolve: (value) => {
				clearTimeout(timeout);
				resolve(value);
			},
			reject: (error) => {
				clearTimeout(timeout);
				reject(error);
			},
		});
		socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
	});
const evaluate = async (expression, contextId) => {
	const response = await send('Runtime.evaluate', {
		expression,
		awaitPromise: true,
		returnByValue: true,
		...(contextId ? { contextId } : {}),
	});
	if (response.exceptionDetails)
		throw Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
	return response.result.value;
};
const waitFor = async (expression, predicate, label, contextId) => {
	let last;
	for (let i = 0; i < 160; i++) {
		last = await evaluate(expression, contextId).catch((error) => 'ERROR: ' + error.message);
		if (predicate(last)) return last;
		await pause(125);
	}
	throw Error('Timed out ' + label + ': ' + JSON.stringify(last));
};
const check = async (label, task) => {
	try {
		const evidence = await task();
		if (typeof evidence === 'string' && evidence.startsWith('UNVERIFIED:')) {
			unverified.push(label);
			console.warn(label + ': ' + evidence);
		} else console.log('PASS ' + label + (evidence === undefined ? '' : ': ' + JSON.stringify(evidence)));
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		failures.push({ label, message });
		console.error('FAIL ' + label + ': ' + message);
	}
};
const openMenu = async (path) => {
	for (const label of path) {
		const found = await evaluate(
			'(() => {const el=[...document.querySelectorAll(".vo-application-menu .vo-menu-entry")].find(el=>el.querySelector(":scope > .vo-menu-item > span")?.textContent===' +
				JSON.stringify(label) +
				');el?.querySelector(":scope > .vo-menu-item")?.click();return !!el;})()'
		);
		assert.equal(found, true, 'Missing desktop menu item ' + label);
	}
};
const openBuiltin = async (label) => {
	// an install writes its desktop file asynchronously (src/dom/appRegistry.ts)
	await waitFor('window.vibeosApps.list().some((entry) => entry.name === ' + JSON.stringify(label) + ')', Boolean, label + ' in the applications folder');
	await evaluate('document.querySelector(".vo-applications")?.click()');
	await openMenu(['Other', label]);
	await waitFor(
		'document.querySelector(".vo-wasm-frame")?.dataset.wasmLoaded',
		(value) => value === 'true',
		label + ' loaded'
	);
};
const closeBuiltin = async () => {
	await evaluate('document.querySelector(".vo-window:has(.vo-wasm-frame) .vo-window-close")?.click()');
	await waitFor(
		'document.querySelector(".vo-wasm-frame") === null',
		(value) => value === true,
		'WASM window cleanup'
	);
};
const runtimeContext = async () => {
	const tree = await send('Page.getFrameTree');
	const visit = (node) => {
		if (node.frame.url.includes('/wasm-apps/runtime.html')) return node.frame.id;
		for (const child of node.childFrames ?? []) {
			const found = visit(child);
			if (found) return found;
		}
		return null;
	};
	const id = visit(tree.frameTree);
	if (!id) {
		for (let i = 0; i < 80; i++) {
			const target = [...childSessions.values()].find((item) => item.url.includes('/wasm-apps/runtime.html'));
			if (target) return { sessionId: target.sessionId };
			await pause(100);
		}
		return null;
	}
	return (async () => {
		for (let i = 0; i < 80; i++) {
			const value = [...contexts.values()].find((ctx) => ctx.auxData?.frameId === id && ctx.auxData?.isDefault);
			if (value) return { contextId: value.id };
			await pause(100);
		}
		throw Error('No CDP execution context for runtime frame ' + id);
	})();
};
try {
	const response = await fetch(cdp + '/json/new?about:blank', { method: 'PUT' });
	assert.ok(response.ok, 'Chrome CDP cannot create disposable tab');
	page = await response.json();
	socket = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, { once: true });
		socket.addEventListener('error', reject, { once: true });
	});
	socket.addEventListener('message', (event) => {
		const message = JSON.parse(event.data);
		if (message.method === 'Target.attachedToTarget') {
			const data = message.params;
			childSessions.set(data.sessionId, { sessionId: data.sessionId, url: data.targetInfo.url });
			void send('Runtime.enable', {}, data.sessionId).catch(() => {});
		}
		if (message.method === 'Target.detachedFromTarget') childSessions.delete(message.params.sessionId);
		if (message.method === 'Runtime.executionContextCreated')
			contexts.set(message.params.context.id, message.params.context);
		if (message.method === 'Runtime.executionContextDestroyed') contexts.delete(message.params.executionContextId);
		if (message.method === 'Runtime.executionContextsCleared') contexts.clear();
		if (!message.id) return;
		const job = pending.get(message.id);
		if (!job) return;
		pending.delete(message.id);
		if (message.error) job.reject(Error(JSON.stringify(message.error)));
		else job.resolve(message.result);
	});
	await send('Page.enable');
	await send('Runtime.enable');
	await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
	await send('Page.navigate', { url: origin });
	await waitFor(
		'document.querySelector("#vibeos-root")?.dataset.booted',
		(value) => value === 'true',
		'desktop boot'
	);
	initialStorage = await evaluate('localStorage.getItem(' + JSON.stringify(storageKey) + ')');
	await evaluate('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');

	await check('runtime CSP is restrictive', async () => {
		const res = await fetch(new URL('/wasm-apps/runtime.html', origin));
		assert.equal(res.status, 200);
		const html = await res.text();
		const match = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i);
		assert.ok(match, 'CSP meta missing');
		const csp = match[1];
		for (const part of [
			"default-src 'none'",
			'connect-src blob:',
			"object-src 'none'",
			"form-action 'none'",
			"script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:",
		])
			assert.ok(csp.includes(part), 'CSP missing: ' + part);
		assert.ok(!/\s'unsafe-eval'(?:\s|;|$)/.test(csp), 'CSP permits unrestricted JS eval');
		return csp;
	});
	await check('actual sandbox, opaque origin, JS and native C WASM', async () => {
		await openBuiltin('WASM Counter');
		assert.equal(
			await evaluate('document.querySelector(".vo-wasm-frame")?.getAttribute("sandbox")'),
			'allow-scripts'
		);
		assert.equal(await evaluate('document.querySelector(".vo-wasm-frame")?.contentDocument === null'), true);
		const frame = await runtimeContext();
		const state = !frame
			? { origin: 'not-observable', parentReadable: false, unavailable: 'CDP frame not exposed' }
			: frame.sessionId
				? (
						await send(
							'Runtime.evaluate',
							{
								expression:
									'({origin:location.origin,parentReadable:(()=>{try{return !!parent.document.body}catch{return false}})()})',
								returnByValue: true,
								awaitPromise: true,
							},
							frame.sessionId
						)
					).result.value
				: await evaluate(
						'({origin: location.origin, parentReadable:(()=>{try{return !!parent.document.body}catch{return false}})()})',
						frame.contextId
					);
		if (frame) assert.equal(state.origin, 'null');
		else console.warn('Direct CDP frame inspection unavailable; independent in-frame security probe follows');
		assert.equal(state.parentReadable, false);
		const logs = await evaluate('document.querySelector(".vo-wasm-frame")?.dataset.wasmLog ?? ""');
		assert.match(logs, /WebAssembly multiply\(6,7\) = 42/);
		assert.match(logs, /Asset loaded:/);
		return { state, logs: logs.slice(-300) };
	});
	await check('window close removes isolated frame', async () => {
		await closeBuiltin();
		assert.equal(await evaluate('document.querySelectorAll(".vo-wasm-frame").length'), 0);
		return 'frame removed';
	});
	await check('live iframe origin, parent isolation and CSP network denial', async () => {
		// The probe is a standalone, trusted fixture loaded through the same
		// manifest, Blob module and sandbox pipeline as every user WASM app.
		// It reports observations through the existing log bridge, without
		// giving the parent access to the cross-origin iframe DOM.
		const fixture = '/wasm-apps/security-probe/manifest.json';
		const probeId = 'vibeos_security_probe';
		try {
			await evaluate(
				// the page's own module instance (vite gives a module changed since the
				// server started a ?t= URL, and a bare import would be a second copy)
					'(async()=>{const apps=await import(performance.getEntriesByType("resource").map(e=>e.name).find(u=>u.includes("/src/dom/wasmApps.ts"))??"/src/dom/wasmApps.ts");' +
					'await apps.installWasmApp(' +
					JSON.stringify(new URL(fixture, origin).href) +
					');return true;})()'
			);
			await openBuiltin('WASM Sandbox Security Probe');
			const log = await waitFor(
				'document.querySelector(".vo-wasm-frame")?.dataset.wasmLog ?? ""',
				(value) => value.includes('VIBEOS_SECURITY_PROBE '),
				'in-frame CSP probe results'
			);
			const match = log.match(/VIBEOS_SECURITY_PROBE (\{[^\n]*\})/);
			assert.ok(match, 'The sandbox did not report security observations');
			const result = JSON.parse(match[1]);
			assert.equal(result.securityOrigin, 'null', 'WASM iframe did not receive an opaque security origin');
			assert.equal(result.urlOrigin, new URL(origin).origin, 'WASM iframe URL origin unexpectedly changed');
			assert.equal(result.parentBlocked, true, 'WASM iframe accessed the parent desktop');
			assert.equal(result.outboundAllowed, false, 'WASM sandbox allowed an outbound network request');
			assert.equal(result.outboundError, 'TypeError', 'CSP failure did not reject the outbound fetch');
			return result;
		} finally {
			try {
				if (await evaluate('!!document.querySelector(".vo-wasm-frame")').catch(() => false))
					await closeBuiltin();
			} finally {
				// the install's desktop file goes with it (src/dom/appRegistry.ts)
				await evaluate(
					'(async()=>{const apps=await import(performance.getEntriesByType("resource").map(e=>e.name).find(u=>u.includes("/src/dom/wasmApps.ts"))??"/src/dom/wasmApps.ts");' +
						'if(!(' + JSON.stringify(initialStorage) + '??"").includes(' + JSON.stringify('"' + probeId + '"') + '))apps.uninstallWasmApp(' + JSON.stringify(probeId) + ');return true;})()'
				);
				await evaluate(
					'(()=>{const old=' +
						JSON.stringify(initialStorage) +
						';' +
						'if(old===null)localStorage.removeItem(' +
						JSON.stringify(storageKey) +
						');' +
						'else localStorage.setItem(' +
						JSON.stringify(storageKey) +
						',old);' +
						'window.dispatchEvent(new Event("vibeos:apps-changed"));return true;})()'
				);
			}
		}
	});
	await check('Emscripten compiled C stdout and cleanup', async () => {
		await openBuiltin('Emscripten Console');
		const logs = await evaluate('document.querySelector(".vo-wasm-frame")?.dataset.wasmLog ?? ""');
		assert.match(logs, /Hello from an Emscripten-compiled C application/);
		assert.match(logs, /vibeos_square\(12\) = 144/);
		await closeBuiltin();
		return logs.slice(-300);
	});
	await check('404, malformed manifest, and path escape rejected without installation', async () => {
		await evaluate('document.querySelector(".vo-applications")?.click()');
		await openMenu(['System', 'WASM App Manager']);
		await waitFor('!!document.querySelector(".vo-wasm-install-form")', Boolean, 'WASM App Manager form');
		// The App Manager is present in both development and production builds.
		// Scoped fetch fixtures are restored before returning.
		const results = await evaluate(`(async()=>{
			const original = window.fetch;
			const base = location.origin + '/wasm-apps/security-fixture/';
			const bad = [
				{label:'404',url:location.origin+'/wasm-apps/missing-security-manifest.json',fixture:null},
				{label:'invalid-version',url:base+'bad-version.json',fixture:{version:2,id:'bad_version',title:'Bad',runtime:'wasm',wasm:'a.wasm',width:300,height:300}},
				{label:'path-escape',url:base+'bad-path.json',fixture:{version:1,id:'bad_escape',title:'Bad',runtime:'wasm',wasm:'../outside.wasm',width:300,height:300}},
				{label:'absolute-url',url:base+'bad-absolute.json',fixture:{version:1,id:'bad_url',title:'Bad',runtime:'wasm',wasm:'https://example.com/remote.wasm',width:300,height:300}},
			];
			const output=[];
			try{
				window.fetch=(input,options)=>{
					const url=String(input instanceof Request?input.url:input);
					const selected=bad.find(item=>item.fixture&&item.url===url);
					if(selected)return Promise.resolve(new Response(JSON.stringify(selected.fixture),{status:200,headers:{'content-type':'application/json'}}));
					return original.call(window,input,options);
				};
				for(const fixture of bad){
					const form=document.querySelector('.vo-wasm-install-form');
					const address=form.querySelector('input');
					address.value=fixture.url;
					form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
					let status='';
					for(let i=0;i<150;i++){
						await new Promise(resolve=>setTimeout(resolve,35));
						status=document.querySelector('.vo-wasm-manager-status')?.textContent||'';
						if(!form.querySelector('button')?.disabled)break;
					}
					output.push({label:fixture.label,allowed:!status.startsWith('Cannot install WASM app:'),status});
				}
			}finally{window.fetch=original}
			return output;
		})()`);
		for (const result of results) assert.equal(result.allowed, false, result.label + ' incorrectly installed');
		assert.deepEqual(
			results.map((item) => item.label),
			['404', 'invalid-version', 'path-escape', 'absolute-url']
		);
		return results;
	});
	await check('original app installation storage unchanged', async () => {
		const finalStorage = await evaluate('localStorage.getItem(' + JSON.stringify(storageKey) + ')');
		assert.equal(finalStorage, initialStorage, 'Test modified existing installed applications');
		return { existingEntriesUntouched: true, originallyPresent: initialStorage !== null };
	});
	assert.equal(failures.length, 0, 'Security tests failed: ' + JSON.stringify(failures));
	console.log(
		'Chromium WASM security smoke: verified checks passed; ' +
			unverified.length +
			' checks not directly verified: ' +
			JSON.stringify(unverified) +
			'; origin ' +
			origin
	);
} finally {
	if (socket) socket.close();
	if (page) await fetch(cdp + '/json/close/' + page.id).catch(() => {});
}
