// Unit tests for vibeOS zero-overhead StompRealm, StompVM, Electron contextBridge
// callable membrane, and no-iframe <stomp-viewport> adapter.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Resolve extensionless relative TypeScript imports when running directly under Node.
registerHooks({
	resolve(specifier, context, nextResolve) {
		if (
			(specifier.startsWith('./') || specifier.startsWith('../')) &&
			!path.extname(specifier) &&
			context.parentURL?.startsWith('file://')
		) {
			const parentDir = path.dirname(fileURLToPath(context.parentURL));
			const tsCandidate = path.resolve(parentDir, `${specifier}.ts`);
			if (fs.existsSync(tsCandidate)) {
				return { url: pathToFileURL(tsCandidate).href, shortCircuit: true };
			}
		}
		return nextResolve(specifier, context);
	},
});

// Lightweight DOM + closed ShadowRoot harness for headless Node tests.
function createMockDom() {
	const createdTags = [];
	const hostStyleTags = [];

	class MockShadowRoot {
		constructor(mode) {
			this.mode = mode;
			this.adoptedStyleSheets = [];
			this.children = [];
		}
		appendChild(node) {
			node.parentNode = this;
			this.children.push(node);
			return node;
		}
		removeChild(node) {
			const idx = this.children.indexOf(node);
			if (idx >= 0) this.children.splice(idx, 1);
			node.parentNode = null;
			return node;
		}
	}

	class MockElement {
		constructor(tagName, ownerDocument) {
			this.tagName = tagName.toUpperCase();
			this.ownerDocument = ownerDocument;
			this.style = {};
			this.attributes = new Map();
			this.children = [];
			this.parentNode = null;
			this.className = '';
			this.innerHTML = '';
			this.shadowRoot = null;
			this._closedShadowRoot = null;
			this._shadowMode = null;
		}
		setAttribute(name, value) {
			this.attributes.set(name, String(value));
		}
		getAttribute(name) {
			return this.attributes.has(name) ? this.attributes.get(name) : null;
		}
		removeAttribute(name) {
			this.attributes.delete(name);
		}
		attachShadow(init) {
			this._shadowMode = init.mode;
			const sr = new MockShadowRoot(init.mode);
			if (init.mode === 'open') {
				this.shadowRoot = sr;
			} else {
				this.shadowRoot = null;
				this._closedShadowRoot = sr;
			}
			return sr;
		}
		appendChild(node) {
			node.parentNode = this;
			this.children.push(node);
			if (node.tagName === 'STYLE') {
				hostStyleTags.push(node);
			}
			return node;
		}
		removeChild(node) {
			const idx = this.children.indexOf(node);
			if (idx >= 0) this.children.splice(idx, 1);
			node.parentNode = null;
			return node;
		}
		remove() {
			if (this.parentNode) {
				this.parentNode.removeChild(this);
			}
		}
	}

	const doc = {
		head: null,
		body: null,
		createElement(tagName) {
			createdTags.push(tagName.toLowerCase());
			return new MockElement(tagName, doc);
		},
	};
	doc.head = new MockElement('head', doc);
	doc.body = new MockElement('body', doc);

	return { doc, createdTags, hostStyleTags };
}

test('1. zero-overhead idle state before first use', async () => {
	const beforeGlobals = new Set(Object.getOwnPropertyNames(globalThis));
	const beforeObjProto = new Set(Object.getOwnPropertyNames(Object.prototype));
	const beforeArrProto = new Set(Object.getOwnPropertyNames(Array.prototype));
	const beforeFnProto = new Set(Object.getOwnPropertyNames(Function.prototype));

	let timerCallsDuringImport = 0;
	const origSetTimeout = globalThis.setTimeout;
	const origSetInterval = globalThis.setInterval;
	globalThis.setTimeout = (...args) => {
		timerCallsDuringImport++;
		return origSetTimeout(...args);
	};
	globalThis.setInterval = (...args) => {
		timerCallsDuringImport++;
		return origSetInterval(...args);
	};

	let adapter;
	try {
		adapter = await import('./stompRealmAdapter.ts');
	} finally {
		globalThis.setTimeout = origSetTimeout;
		globalThis.setInterval = origSetInterval;
	}

	assert.equal(timerCallsDuringImport, 0, 'importing stompRealmAdapter must schedule 0 timers');
	assert.equal(adapter.isStompRealmCoreLoaded(), false, 'core must not load eagerly on import');
	assert.equal(adapter.isStompViewportLoaded(), false, 'viewport must not load eagerly on import');
	assert.equal(adapter.getLoadedStompRealmCore(), null, 'loaded core accessor must be null when idle');

	const stats = adapter.getStompRuntimeStats();
	assert.deepEqual(stats, {
		coreLoaded: false,
		viewportLoaded: false,
		activeRealms: 0,
		activeContexts: 0,
		activeViewports: 0,
		frozenViewports: 0,
		activeWorkers: 0,
		activeTimers: 0,
		activeSockets: 0,
		activeShadowRoots: 0,
		scriptCacheSize: 0,
	});

	assert.deepEqual(
		Object.getOwnPropertyNames(globalThis).filter((k) => !beforeGlobals.has(k)),
		[],
		'importing adapter must not add host globals',
	);
	assert.deepEqual(
		Object.getOwnPropertyNames(Object.prototype).filter((k) => !beforeObjProto.has(k)),
		[],
		'importing adapter must not mutate Object.prototype',
	);
	assert.deepEqual(
		Object.getOwnPropertyNames(Array.prototype).filter((k) => !beforeArrProto.has(k)),
		[],
		'importing adapter must not mutate Array.prototype',
	);
	assert.deepEqual(
		Object.getOwnPropertyNames(Function.prototype).filter((k) => !beforeFnProto.has(k)),
		[],
		'importing adapter must not mutate Function.prototype',
	);
});

test('2. complete isolation between sibling StompRealms and host desktop', async () => {
	const adapter = await import('./stompRealmAdapter.ts');

	let fetchAborted = false;
	const realmA = await adapter.createStompRealm({
		name: 'app-a',
		origin: 'https://app-a.vibeos.local',
		network: {
			wispEndpoint: 'wss://wisp.baby/',
			fetch: (_url, init) =>
				new Promise((_resolve, reject) => {
					init?.signal?.addEventListener('abort', () => {
						fetchAborted = true;
						reject(new Error('aborted'));
					});
				}),
		},
		moduleLoader: async (spec) => {
			if (spec === 'virtual:math') {
				return 'exports.double = (n) => n * 2; exports.version = 42;';
			}
			throw new Error('not found');
		},
	});

	const realmB = await adapter.createStompRealm({
		name: 'app-b',
		origin: 'https://app-b.vibeos.local',
	});

	assert.equal(adapter.isStompRealmCoreLoaded(), true);
	assert.equal(adapter.isStompViewportLoaded(), false, 'creating realms must not load viewport module');

	// Mutate intrinsics, globals, localStorage, and cookies inside realmA.
	realmA.evaluate(`
		Object.prototype.stompTestLeak = 'from-A';
		Array.prototype.stompArrLeak = 'from-A';
		globalThis.appSecret = 'secret-A';
		localStorage.setItem('session', 'token-A');
		document.cookie = 'sid=cookie-A';
		true;
	`);

	// Host desktop must be completely untouched.
	assert.equal(({}).stompTestLeak, undefined);
	assert.equal(([]).stompArrLeak, undefined);
	assert.equal(globalThis.appSecret, undefined);

	// Sibling realmB must be completely untouched.
	assert.equal(realmB.evaluate('typeof ({}).stompTestLeak'), 'undefined');
	assert.equal(realmB.evaluate('typeof ([]).stompArrLeak'), 'undefined');
	assert.equal(realmB.evaluate('typeof globalThis.appSecret'), 'undefined');
	assert.equal(realmB.evaluate('localStorage.getItem("session")'), null);
	assert.equal(realmB.evaluate('document.cookie'), '');
	assert.equal(realmA.evaluate('localStorage.getItem("session")'), 'token-A');
	assert.equal(realmA.evaluate('document.cookie'), 'sid=cookie-A');

	// TC39 callable membrane: primitives and wrapped functions cross; raw objects throw TypeError.
	const adder = realmA.evaluate('(a, b) => a + b');
	assert.equal(typeof adder, 'function');
	assert.equal(adder(10, 32), 42);
	assert.throws(() => realmA.evaluate('({ raw: 1 })'), TypeError);
	assert.throws(() => adder({ raw: 1 }, 2), TypeError);

	// Host function passed into guest realm via TC39 boundary cannot leak host Function constructor.
	const probeHostCb = realmA.evaluate('(cb) => cb.constructor("return typeof process")()');
	assert.equal(probeHostCb(() => 1), 'undefined');

	// Cross-realm thrown error becomes host TypeError (never leaks guest Error prototype).
	let caughtErr = null;
	try {
		realmA.evaluate('throw new Error("guest boom")');
	} catch (e) {
		caughtErr = e;
	}
	assert.ok(caughtErr instanceof TypeError, 'cross-realm error must be host TypeError');

	// importValue works across boundary.
	const doubleFn = await realmA.importValue('virtual:math', 'double');
	assert.equal(doubleFn(21), 42);
	assert.equal(await realmA.importValue('virtual:math', 'version'), 42);

	// In-flight fetch and timers are aborted/cancelled deterministically on dispose().
	realmA.evaluateRaw('fetch("https://app-a.vibeos.local/stream").catch(() => {}); setTimeout(() => {}, 60000);');
	assert.equal(realmA.getActiveTimerCount(), 1);
	realmA.dispose();
	assert.equal(fetchAborted, true, 'dispose() must abort in-flight fetch');
	assert.equal(realmA.getActiveTimerCount(), 0, 'dispose() must cancel pending timers');
	assert.throws(() => realmA.evaluate('1 + 1'), TypeError);

	realmB.dispose();
	const stats = adapter.getStompRuntimeStats();
	assert.equal(stats.activeRealms, 0);
	assert.equal(stats.activeTimers, 0);
});

test('3. StompVM node:vm compatibility and context isolation', async () => {
	const adapter = await import('./stompRealmAdapter.ts');
	const vm = await adapter.createStompVM();

	const plain = { x: 1 };
	assert.equal(vm.isContext(plain), false);
	assert.equal(vm.isContext(null), false);
	assert.equal(vm.isContext(123), false);

	const ctxA = vm.createContext({ count: 10 });
	const ctxB = vm.createContext({ count: 100 });
	assert.equal(vm.isContext(ctxA), true);
	assert.equal(vm.isContext(ctxB), true);

	const script = new vm.Script('count += 5; var tag = "ctx-" + count; count * 2', {
		filename: 'counter.js',
	});
	assert.ok(script.createCachedData() instanceof Uint8Array);
	assert.equal(script.runInContext(ctxA), 30);
	assert.equal(ctxA.count, 15);
	assert.equal(ctxA.tag, 'ctx-15');

	assert.equal(script.runInContext(ctxB), 210);
	assert.equal(ctxB.count, 105);
	assert.equal(ctxB.tag, 'ctx-105');

	// runInNewContext automatically disposes its temporary realm.
	const newResult = vm.runInNewContext('a + b', { a: 7, b: 8 });
	assert.equal(newResult, 15);

	// runInContext functional helper.
	assert.equal(vm.runInContext('count + 1', ctxA), 16);

	// compileFunction helper.
	const compiled = vm.compileFunction('return x * y;', ['x', 'y']);
	assert.equal(compiled(6, 7), 42);

	vm.disposeContext(ctxA);
	vm.disposeContext(ctxB);
	assert.equal(vm.isContext(ctxA), false);
	assert.equal(vm.isContext(ctxB), false);

	const stats = adapter.getStompRuntimeStats();
	assert.equal(stats.activeContexts, 0);
	assert.equal(stats.activeRealms, 0);
});

test('4. Electron contextBridge callable membrane prevents host prototype leaks', async () => {
	const adapter = await import('./stompRealmAdapter.ts');
	const { createIpcBus } = await import('../electron/ipc.ts');

	const bus = createIpcBus();
	bus.ipcMain.handle('vibe:ping', (_event, payload) => ({
		ok: true,
		reply: `pong:${payload}`,
	}));

	const sandbox = await adapter.createElectronPreloadSandbox({
		name: 'vesktop-preload',
		ipcRenderer: bus.ipcRenderer,
	});

	let listenerCalls = 0;
	const onUpdate = (_ev, val) => {
		listenerCalls += Number(val);
	};
	sandbox.ipcRenderer.on('vibe:tick', onUpdate);
	bus.emitToRenderer('vibe:tick', 3);
	assert.equal(listenerCalls, 3);

	sandbox.contextBridge.exposeInMainWorld('vibeApp', {
		version: '2.0.0',
		features: ['stomp', 'wisp'],
		meta: { isolated: true },
		add: (a, b) => Number(a) + Number(b),
		ping: (msg) => sandbox.ipcRenderer.invoke('vibe:ping', msg),
		callWithCallback: (cb) => cb('hello-from-host'),
		fail: () => {
			throw new Error('host-internal-error');
		},
		failNullProto: () => {
			throw Object.create(null);
		},
		rejectAsync: () => Promise.reject(new Error('host-async-boom')),
		rejectNullProto: () => Promise.reject(Object.create(null)),
		returnNonPlain: () => new Map([['secret', 1]]),
		echo: (x) => x,
		protoPayload: JSON.parse('{"__proto__":{"polluted":true},"safe":1}'),
	});

	// Exposed primitives, arrays, nested objects, sync functions, and callbacks work.
	assert.equal(sandbox.evaluateInMainWorld('vibeApp.version'), '2.0.0');
	assert.equal(sandbox.evaluateInMainWorld('vibeApp.meta.isolated'), true);
	assert.equal(sandbox.evaluateInMainWorld('vibeApp.features[0]'), 'stomp');
	assert.equal(sandbox.evaluateInMainWorld('vibeApp.add(19, 23)'), 42);
	assert.equal(
		sandbox.evaluateInMainWorld('vibeApp.callWithCallback((s) => s.toUpperCase())'),
		'HELLO-FROM-HOST',
	);

	// Async IPC invocation returns a guest-realm Promise resolving to guest-realm frozen data.
	const rawPingPromise = sandbox.evaluateRaw('vibeApp.ping("vibeos")');
	assert.equal(rawPingPromise instanceof Promise, false, 'returned Promise must not be host Promise');
	assert.equal(sandbox.evaluateInMainWorld('vibeApp.ping("vibeos") instanceof Promise'), true);
	const pingReply = await rawPingPromise;
	assert.equal(pingReply.ok, true);
	assert.equal(pingReply.reply, 'pong:vibeos');

	// Exposed objects are frozen in the guest realm.
	assert.equal(sandbox.evaluateInMainWorld('Object.isFrozen(vibeApp)'), true);
	assert.equal(sandbox.evaluateInMainWorld('Object.isFrozen(vibeApp.meta)'), true);
	assert.equal(sandbox.evaluateInMainWorld('Object.isFrozen(vibeApp.features)'), true);

	// Zero host prototype leaks across Object, Array, Function, Error, TypeError, and Promise.
	const hostObjProto = Object.prototype;
	const hostArrProto = Array.prototype;
	const hostFnProto = Function.prototype;
	const hostFnCtor = Function;
	const guestObjProto = sandbox.evaluateRaw('Object.getPrototypeOf(vibeApp)');
	const guestArrProto = sandbox.evaluateRaw('Object.getPrototypeOf(vibeApp.features)');
	const guestFnProto = sandbox.evaluateRaw('Object.getPrototypeOf(vibeApp.add)');
	const guestFnCtor = sandbox.evaluateRaw('vibeApp.add.constructor');

	assert.notEqual(guestObjProto, hostObjProto, 'exposed object must not inherit host Object.prototype');
	assert.notEqual(guestArrProto, hostArrProto, 'exposed array must not inherit host Array.prototype');
	assert.notEqual(guestFnProto, hostFnProto, 'exposed function must not inherit host Function.prototype');
	assert.notEqual(guestFnCtor, hostFnCtor, 'exposed function must not expose host Function constructor');
	assert.equal(
		sandbox.evaluateInMainWorld('vibeApp.add.constructor("return typeof process")()'),
		'undefined',
		'guest cannot escape to host via exposedFn.constructor',
	);
	// Strict-mode wrapper blocks .caller traversal and throws guest TypeError.
	const callerErr = sandbox.evaluateRaw('(() => { try { return vibeApp.add.caller; } catch (e) { return e; } })()');
	assert.equal(callerErr instanceof Error, false, 'strict wrapper .caller error must not be host Error');

	// Thrown host error (and null-proto throw) becomes a guest Error, never leaking host Error.prototype.
	const errCheck = sandbox.evaluateInMainWorld(`
		(() => {
			try {
				vibeApp.fail();
				return 'no-throw';
			} catch (e) {
				return (e instanceof Error) && e.message === 'host-internal-error';
			}
		})()
	`);
	assert.equal(errCheck, true);
	const rawGuestErr = sandbox.evaluateRaw('(() => { try { vibeApp.fail(); } catch (e) { return e; } })()');
	assert.equal(rawGuestErr instanceof Error, false, 'caught guest error must not be instanceof host Error');

	const rawNullProtoErr = sandbox.evaluateRaw('(() => { try { vibeApp.failNullProto(); } catch (e) { return e; } })()');
	assert.equal(rawNullProtoErr instanceof Error, false, 'null-proto throw must not leak host TypeError');

	// Passing invalid guest arg (Date/circular) or returning non-plain host object must throw guest TypeError, NEVER host TypeError.
	const invalidArgErr = sandbox.evaluateRaw('(() => { try { vibeApp.echo(new Date()); } catch (e) { return e; } })()');
	assert.equal(invalidArgErr instanceof Error, false, 'invalid guest arg error must not be host TypeError');
	assert.equal(
		sandbox.evaluateInMainWorld(
			'(() => { try { vibeApp.echo(new Date()); return false; } catch (e) { return (e instanceof TypeError) && e.constructor.constructor("return typeof process")() === "undefined"; } })()',
		),
		true,
	);
	const invalidRetErr = sandbox.evaluateRaw('(() => { try { vibeApp.returnNonPlain(); } catch (e) { return e; } })()');
	assert.equal(invalidRetErr instanceof Error, false, 'non-plain host return error must not be host TypeError');
	assert.equal(
		sandbox.evaluateInMainWorld(
			'(() => { try { vibeApp.returnNonPlain(); return false; } catch (e) { return (e instanceof TypeError) && e.constructor.constructor("return typeof process")() === "undefined"; } })()',
		),
		true,
	);

	// Rejected host Promises (including null-prototype rejections) reject with guest Error, never host Error.
	const asyncRejectHostLeak = await sandbox.evaluateRaw(`
		vibeApp.rejectAsync().then(
			() => 'resolved',
			(e) => ({ isGuestErr: e instanceof Error, msg: e.message, procType: e.constructor.constructor("return typeof process")() })
		)
	`);
	assert.equal(asyncRejectHostLeak.isGuestErr, true);
	assert.equal(asyncRejectHostLeak.msg, 'host-async-boom');
	assert.equal(asyncRejectHostLeak.procType, 'undefined');
	const rawRejectedErr = await sandbox.evaluateRaw('vibeApp.rejectNullProto().catch((e) => e)');
	assert.equal(rawRejectedErr instanceof Error, false, 'rejected null-proto must not leak host Error');

	// __proto__ keys must not pollute host or guest Object.prototype.
	assert.equal(({}).polluted, undefined);
	assert.equal(sandbox.evaluateInMainWorld('({}).polluted'), undefined);
	sandbox.evaluateInMainWorld('vibeApp.echo(JSON.parse(\'{"__proto__":{"pollutedFromGuest":true}}\')); true');
	assert.equal(({}).pollutedFromGuest, undefined);

	// Guest tampering with global constructors or Object.prototype setters cannot subvert primordial membrane.
	sandbox.evaluateRaw(`
		Object.defineProperty(Object.prototype, 'tamperedProp', {
			set() { throw new Error('setter-hijack'); },
			configurable: true,
		});
		globalThis.Object = function FakeObject() {};
		globalThis.Array = function FakeArray() {};
		globalThis.Error = function FakeError() {};
		globalThis.TypeError = function FakeTypeError() {};
		globalThis.Promise = function FakePromise() {};
	`);
	sandbox.contextBridge.exposeInMainWorld('afterTamper', {
		tamperedProp: 'safe-value',
		items: [1, 2],
	});
	assert.equal(sandbox.evaluateInMainWorld('afterTamper.tamperedProp'), 'safe-value');
	assert.equal(sandbox.evaluateInMainWorld('afterTamper.items[1]'), 2);
	assert.notEqual(Object.getPrototypeOf(sandbox.evaluateRaw('afterTamper')), hostObjProto);

	// Exposing non-plain host instances (custom class) is rejected with TypeError.
	class HostSecretClass {
		secret() {
			return 'leaked';
		}
	}
	assert.throws(
		() => sandbox.contextBridge.exposeInMainWorld('badApi', new HostSecretClass()),
		TypeError,
	);

	// dispose() unsubscribes IPC listeners and returns active counts to 0.
	sandbox.dispose();
	bus.emitToRenderer('vibe:tick', 10);
	assert.equal(listenerCalls, 3, 'disposed preload sandbox must not receive further IPC events');
	assert.equal(adapter.getStompRuntimeStats().activeRealms, 0);
});

test('5. no-iframe <stomp-viewport>, scoped CSS separation, auto-freeze on minimize, and 10x dispose()', async () => {
	const adapter = await import('./stompRealmAdapter.ts');
	const { doc, createdTags, hostStyleTags } = createMockDom();
	const container = doc.createElement('div');
	doc.body.appendChild(container);

	const vp1 = await adapter.mountStompViewport(container, {
		id: 'app-one',
		html: '<p class="msg">App One</p>',
		stylesheets: [
			':root { --accent: red; } html, body { background: #111; } @media (prefers-color-scheme: dark) { body { color: #eee; } :root { --dark: 1; } } @keyframes pulse { from { opacity: 0; } to { opacity: 1; } } .msg { animation: pulse 1s infinite; } :host-context(.desktop-dark:not(.light)) .msg { color: pink; }',
		],
		document: doc,
	});

	const vp2 = await adapter.mountStompViewport(container, {
		id: 'app-two',
		html: '<p class="msg">App Two</p>',
		stylesheets: [
			':root { --accent: blue; } body { background: #fff; } @keyframes pulse { from { opacity: 1; } to { opacity: 0; } } .msg { animation-name: pulse; }',
		],
		document: doc,
	});

	assert.equal(adapter.isStompViewportLoaded(), true);
	// No iframes created, no <style> tags leaked to host document.
	assert.equal(createdTags.includes('iframe'), false, 'viewport must not create any <iframe>');
	assert.equal(hostStyleTags.length, 0, 'viewport must not inject <style> tags into host document');
	assert.equal(vp1.hostElement.shadowRoot, null, 'ShadowRoot must be closed (hostElement.shadowRoot === null)');
	assert.equal(vp1.hostElement._shadowMode, 'closed');
	assert.equal(vp2.hostElement.shadowRoot, null);

	// Base isolation stylesheet enforces containment + all: initial reset.
	const sheets1 = vp1.getAdoptedStyleSheetTexts();
	const sheets2 = vp2.getAdoptedStyleSheetTexts();
	assert.ok(sheets1[0].includes('contain: layout style paint;'));
	assert.ok(sheets1[0].includes('isolation: isolate;'));
	assert.ok(sheets1[0].includes('all: initial;'));

	// Scoped CSS remaps :root, html, body (including inside @media), namespaces @keyframes uniquely, and neutralizes nested :host-context.
	assert.ok(sheets1[1].includes(':host, .stomp-viewport-root'));
	assert.ok(sheets1[1].includes('.stomp-html'));
	assert.ok(sheets1[1].includes('.stomp-body'));
	assert.ok(sheets1[1].includes('@media (prefers-color-scheme: dark) { .stomp-body { color: #eee; } :host, .stomp-viewport-root { --dark: 1; } }'));
	assert.ok(sheets1[1].includes('@keyframes app-one-pulse'));
	assert.ok(sheets1[1].includes('animation: app-one-pulse 1s infinite'));
	assert.equal(sheets1[1].includes(':host-context('), false);
	assert.equal(sheets1[1].includes('.desktop-dark'), false);

	assert.ok(sheets2[1].includes('@keyframes app-two-pulse'));
	assert.ok(sheets2[1].includes('animation-name: app-two-pulse'));

	// Window lifecycle: minimize freezes realm timers, restore resumes, closed disposes.
	const listeners = new Map();
	const fakeWindow = {
		on(ev, fn) {
			if (!listeners.has(ev)) listeners.set(ev, new Set());
			listeners.get(ev).add(fn);
		},
		off(ev, fn) {
			listeners.get(ev)?.delete(fn);
		},
		emit(ev) {
			for (const fn of [...(listeners.get(ev) ?? [])]) fn();
		},
	};

	vp1.bindWindowLifecycle(fakeWindow);
	const vp1Realm = vp1.realm;
	let observerPaused = 0;
	let observerResumed = 0;
	let observerDisconnected = 0;
	vp1.registerObserver({
		pause: () => {
			observerPaused++;
		},
		resume: () => {
			observerResumed++;
		},
		disconnect: () => {
			observerDisconnected++;
		},
	});
	vp1Realm.evaluateRaw('setTimeout(() => {}, 60000); requestAnimationFrame(() => {});');
	assert.equal(vp1Realm.getActiveTimerCount(), 2);
	assert.equal(vp1Realm.getActiveAnimationFrameCount(), 1);

	fakeWindow.emit('minimize');
	assert.equal(vp1.isFrozen(), true);
	assert.equal(vp1.hostElement.getAttribute('data-stomp-frozen'), 'true');
	assert.equal(vp1Realm.getActiveTimerCount(), 0, 'minimized viewport must freeze guest timers and rAF');
	assert.equal(vp1Realm.getActiveAnimationFrameCount(), 0, 'minimized viewport must pause guest rAF');
	assert.equal(observerPaused, 1, 'minimized viewport must pause registered observers');
	assert.equal(adapter.getStompRuntimeStats().frozenViewports, 1);

	fakeWindow.emit('restore');
	assert.equal(vp1.isFrozen(), false);
	assert.equal(vp1Realm.getActiveTimerCount(), 2, 'restored viewport must resume guest timers and rAF');
	assert.equal(vp1Realm.getActiveAnimationFrameCount(), 1, 'restored viewport must resume guest rAF');
	assert.equal(observerResumed, 1, 'restored viewport must resume registered observers');
	assert.equal(adapter.getStompRuntimeStats().frozenViewports, 0);

	fakeWindow.emit('closed');
	assert.equal(vp1.isDisposed(), true);
	assert.equal(vp1Realm.isDisposed(), true);
	assert.equal(vp1.realm, null, 'disposed viewport must release its realm reference');
	assert.equal(observerDisconnected, 1, 'disposed viewport must disconnect registered observers');
	assert.equal(vp1.hostElement._closedShadowRoot.children.length, 0, 'disposed viewport must clear shadowRoot children');

	vp2.dispose();
	assert.equal(container.children.length, 0, 'disposed viewports must detach from container');

	// 10x open/close stress check: all active counts must return strictly to 0.
	for (let i = 0; i < 10; i++) {
		const vp = await adapter.mountStompViewport(container, {
			id: `stress-${i}`,
			html: `<div>App ${i}</div>`,
			stylesheets: ['body { color: green; }'],
			document: doc,
		});
		vp.realm.evaluateRaw('setTimeout(() => {}, 60000);');
		assert.equal(vp.realm.getActiveTimerCount(), 1);
		vp.dispose();
	}

	const finalStats = adapter.getStompRuntimeStats();
	assert.equal(finalStats.activeRealms, 0, 'activeRealms must return to 0');
	assert.equal(finalStats.activeContexts, 0, 'activeContexts must return to 0');
	assert.equal(finalStats.activeViewports, 0, 'activeViewports must return to 0');
	assert.equal(finalStats.frozenViewports, 0, 'frozenViewports must return to 0');
	assert.equal(finalStats.activeWorkers, 0, 'activeWorkers must return to 0');
	assert.equal(finalStats.activeTimers, 0, 'activeTimers must return to 0');
	assert.equal(finalStats.activeSockets, 0, 'activeSockets must return to 0');
	assert.equal(finalStats.activeShadowRoots, 0, 'activeShadowRoots must return to 0');
});
