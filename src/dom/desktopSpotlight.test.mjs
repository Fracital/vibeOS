import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
	load(url, context, next) {
		if (url.endsWith('.css')) {
			return { format: 'module', source: 'export default "";', shortCircuit: true };
		}
		return next(url, context);
	},
});

const {
	buildFrameUrl,
	installRewardedFrameHooks,
	mountDesktopSpotlight,
	observeSizedElements,
	unwrapDestination,
} = await import('./desktopSpotlight.ts');

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');

class FakeNode {
	constructor(tagName) {
		this.tagName = String(tagName || 'DIV').toUpperCase();
		this.children = [];
		this.parentNode = null;
		this.attributes = new Map();
		this.listeners = new Map();
		this.style = {};
		this.hidden = false;
		this.tabIndex = 0;
		this.title = '';
		this.type = '';
		this._textContent = '';
		this._classSet = new Set();
		const self = this;
		this.classList = {
			add(...names) {
				for (const n of names) if (n) self._classSet.add(n);
			},
			remove(...names) {
				for (const n of names) self._classSet.delete(n);
			},
			contains(name) {
				return self._classSet.has(name);
			},
		};
	}

	get className() {
		return [...this._classSet].join(' ');
	}

	set className(val) {
		this._classSet = new Set(String(val || '').split(/\s+/).filter(Boolean));
	}

	get textContent() {
		if (this.children.length === 0) return this._textContent;
		return this._textContent + this.children.map((c) => c.textContent).join('');
	}

	set textContent(val) {
		this.children = [];
		this._textContent = String(val ?? '');
	}

	get isConnected() {
		let cur = this;
		while (cur) {
			if (cur.isDocumentRoot) return true;
			cur = cur.parentNode;
		}
		return false;
	}

	append(...nodes) {
		for (const n of nodes) this.appendChild(n);
	}

	appendChild(child) {
		if (child.parentNode) child.parentNode.removeChild(child);
		child.parentNode = this;
		this.children.push(child);
		this._notifyMutation();
		return child;
	}

	removeChild(child) {
		const idx = this.children.indexOf(child);
		if (idx >= 0) {
			this.children.splice(idx, 1);
			child.parentNode = null;
			this._notifyMutation();
		}
		return child;
	}

	remove() {
		if (this.parentNode) this.parentNode.removeChild(this);
	}

	replaceWith(next) {
		const parent = this.parentNode;
		if (!parent) return;
		const idx = parent.children.indexOf(this);
		if (idx < 0) return;
		if (next.parentNode) next.parentNode.removeChild(next);
		this.parentNode = null;
		next.parentNode = parent;
		parent.children[idx] = next;
		parent._notifyMutation();
	}

	setAttribute(name, value) {
		this.attributes.set(name, String(value));
	}

	getAttribute(name) {
		return this.attributes.get(name) ?? null;
	}

	addEventListener(type, fn) {
		let list = this.listeners.get(type);
		if (!list) {
			list = [];
			this.listeners.set(type, list);
		}
		list.push(fn);
	}

	removeEventListener(type, fn) {
		const list = this.listeners.get(type);
		if (!list) return;
		const idx = list.indexOf(fn);
		if (idx >= 0) list.splice(idx, 1);
	}

	dispatchEvent(event) {
		const list = [...(this.listeners.get(event.type) ?? [])];
		for (const fn of list) fn(event);
	}

	click() {
		this.dispatchEvent({ type: 'click', target: this, isTrusted: true });
	}

	matches(selector) {
		for (const raw of selector.split(',')) {
			const part = raw.trim();
			if (!part) continue;
			if (part === "[data-av-rewarded='true']" && this.getAttribute('data-av-rewarded') === 'true') {
				return true;
			}
			if (part.startsWith('.') && this._classSet.has(part.slice(1))) return true;
			if (this.tagName === part.toUpperCase()) return true;
		}
		return false;
	}

	querySelectorAll(selector) {
		const out = [];
		const visit = (node) => {
			for (const child of node.children) {
				if (child.matches && child.matches(selector)) out.push(child);
				if (child.children) visit(child);
			}
		};
		visit(this);
		return out;
	}

	querySelector(selector) {
		return this.querySelectorAll(selector)[0] ?? null;
	}

	getBoundingClientRect() {
		throw new Error('getBoundingClientRect must not be called when ResizeObserver is available');
	}

	_notifyMutation() {
		let cur = this;
		while (cur) {
			if (cur._mutationObservers) {
				for (const obs of cur._mutationObservers) obs._trigger();
			}
			cur = cur.parentNode;
		}
	}
}

function createFakeDomEnvironment() {
	const mutationRecords = [];
	const resizeInstances = [];
	const rafQueue = new Map();
	let nextRafId = 1;
	let intervalCount = 0;

	class FakeMutationObserver {
		constructor(cb) {
			this.cb = cb;
			this.target = null;
			this.options = null;
			this.disconnected = false;
			mutationRecords.push(this);
		}
		observe(target, options) {
			this.target = target;
			this.options = options;
			this.disconnected = false;
			target._mutationObservers = target._mutationObservers || new Set();
			target._mutationObservers.add(this);
		}
		disconnect() {
			this.disconnected = true;
			if (this.target?._mutationObservers) {
				this.target._mutationObservers.delete(this);
			}
		}
		_trigger() {
			if (!this.disconnected) this.cb([]);
		}
	}

	class FakeResizeObserver {
		constructor(cb) {
			this.cb = cb;
			this.targets = new Set();
			this.disconnected = false;
			resizeInstances.push(this);
		}
		observe(el) {
			this.targets.add(el);
			if (el._testSize) {
				this.cb([{ target: el, contentRect: el._testSize }]);
			}
		}
		disconnect() {
			this.disconnected = true;
			this.targets.clear();
		}
		triggerSize(el, width, height) {
			el._testSize = { width, height };
			if (!this.disconnected && this.targets.has(el)) {
				this.cb([{ target: el, contentRect: { width, height } }]);
			}
		}
	}

	const createDoc = (href = 'https://vibeos.test/') => {
		const docEl = new FakeNode('HTML');
		docEl.isDocumentRoot = true;
		const body = new FakeNode('BODY');
		docEl.appendChild(body);
		const listeners = new Map();
		const doc = {
			hidden: false,
			location: { href },
			documentElement: docEl,
			body,
			createElement(tag) {
				const node = new FakeNode(tag);
				if (String(tag).toLowerCase() === 'iframe') {
					const childEnv = createChildWindow('https://fracit.al/_/v');
					node.contentWindow = childEnv.win;
					node.contentDocument = childEnv.doc;
				}
				return node;
			},
			createElementNS(_ns, tag) {
				return new FakeNode(tag);
			},
			createTextNode(text) {
				const t = new FakeNode('#text');
				t._textContent = String(text);
				return t;
			},
			querySelector(sel) {
				return docEl.querySelector(sel);
			},
			querySelectorAll(sel) {
				return docEl.querySelectorAll(sel);
			},
			addEventListener(type, fn) {
				let list = listeners.get(type);
				if (!list) {
					list = [];
					listeners.set(type, list);
				}
				list.push(fn);
			},
			removeEventListener(type, fn) {
				const list = listeners.get(type);
				if (!list) return;
				const idx = list.indexOf(fn);
				if (idx >= 0) list.splice(idx, 1);
			},
			dispatchEvent(ev) {
				for (const fn of [...(listeners.get(ev.type) ?? [])]) fn(ev);
			},
		};
		return doc;
	};

	const requestAnimationFrame = (cb) => {
		const id = nextRafId++;
		rafQueue.set(id, cb);
		return id;
	};
	const cancelAnimationFrame = (id) => {
		rafQueue.delete(id);
	};
	const flushRaf = () => {
		const entries = [...rafQueue.entries()];
		rafQueue.clear();
		for (const [, cb] of entries) cb(0);
	};

	const createChildWindow = (href) => {
		const childDoc = createDoc(href);
		const winListeners = new Map();
		const win = {
			document: childDoc,
			location: new URL(href),
			MutationObserver: FakeMutationObserver,
			ResizeObserver: FakeResizeObserver,
			requestAnimationFrame,
			cancelAnimationFrame,
			setTimeout: globalThis.setTimeout.bind(globalThis),
			clearTimeout: globalThis.clearTimeout.bind(globalThis),
			setInterval() {
				intervalCount++;
				throw new Error('setInterval must not be used in spotlight frames');
			},
			clearInterval() {},
			addEventListener(type, fn) {
				let list = winListeners.get(type);
				if (!list) {
					list = [];
					winListeners.set(type, list);
				}
				list.push(fn);
			},
			removeEventListener(type, fn) {
				const list = winListeners.get(type);
				if (!list) return;
				const idx = list.indexOf(fn);
				if (idx >= 0) list.splice(idx, 1);
			},
			postMessage(data) {
				for (const fn of [...(winListeners.get('message') ?? [])]) fn({ data });
			},
		};
		return { win, doc: childDoc };
	};

	const mainWin = createChildWindow('https://vibeos.test/');
	const store = new Map();
	const localStorage = {
		getItem: (k) => (store.has(k) ? store.get(k) : null),
		setItem: (k, v) => store.set(k, String(v)),
		removeItem: (k) => store.delete(k),
		clear: () => store.clear(),
	};

	return {
		window: mainWin.win,
		document: mainWin.doc,
		localStorage,
		FakeMutationObserver,
		FakeResizeObserver,
		mutationRecords,
		resizeInstances,
		flushRaf,
		getIntervalCount: () => intervalCount,
		createChildWindow,
	};
}

function withDomEnv(fn) {
	const env = createFakeDomEnvironment();
	const saved = {
		window: globalThis.window,
		document: globalThis.document,
		location: globalThis.location,
		localStorage: globalThis.localStorage,
		MutationObserver: globalThis.MutationObserver,
		ResizeObserver: globalThis.ResizeObserver,
		requestAnimationFrame: globalThis.requestAnimationFrame,
		cancelAnimationFrame: globalThis.cancelAnimationFrame,
	};
	globalThis.window = env.window;
	globalThis.document = env.document;
	globalThis.location = env.window.location;
	globalThis.localStorage = env.localStorage;
	globalThis.MutationObserver = env.FakeMutationObserver;
	globalThis.ResizeObserver = env.FakeResizeObserver;
	globalThis.requestAnimationFrame = env.window.requestAnimationFrame;
	globalThis.cancelAnimationFrame = env.window.cancelAnimationFrame;

	const restore = () => {
		for (const [k, v] of Object.entries(saved)) {
			if (v === undefined) delete globalThis[k];
			else globalThis[k] = v;
		}
	};

	let result;
	try {
		result = fn(env);
	} catch (err) {
		restore();
		throw err;
	}
	if (result && typeof result.then === 'function') {
		return result.finally(restore);
	}
	restore();
	return result;
}

test('buildFrameUrl and unwrapDestination build slot URLs and unwrap ad redirects', () => {
	assert.equal(buildFrameUrl('left-rail-1', 'vo-abc'), 'https://fracit.al/_/v?slot=left-rail-1&mw=300&t=vo-abc');
	assert.equal(buildFrameUrl('rewarded', 'rewarded', false), 'https://fracit.al/_/v?slot=rewarded&t=rewarded');
	assert.equal(
		unwrapDestination('https://adclick.g.doubleclick.net/pcs/click?adurl=https%3A%2F%2Fexample.org%2Flanding'),
		'https://example.org/landing'
	);
	assert.equal(unwrapDestination('https://fracit.al/'), null);
});

test('observeSizedElements uses ResizeObserver without attributes:true or getBoundingClientRect, coalesces rAF, respects document.hidden, and disconnects cleanly', () =>
	withDomEnv((env) => {
		const child = env.createChildWindow('https://fracit.al/_/v?slot=left-rail-1');
		const states = [];
		const stop = observeSizedElements(child.win, 'iframe, video', 40.5, 40.5, (matched) => {
			states.push(matched);
		});

		assert.equal(env.mutationRecords.length, 1);
		assert.deepEqual(env.mutationRecords[0].options, { childList: true, subtree: true });

		// Burst of 25 DOM insertions coalesces into a single rAF pass and never calls getBoundingClientRect.
		const creative = new FakeNode('IFRAME');
		for (let i = 0; i < 24; i++) child.doc.body.appendChild(new FakeNode('DIV'));
		child.doc.body.appendChild(creative);

		// While document is hidden, rAF work defers until visibility returns.
		env.document.hidden = true;
		env.flushRaf();
		const ro = env.resizeInstances[0];
		assert.equal(ro.targets.has(creative), false);

		env.document.hidden = false;
		env.document.dispatchEvent({ type: 'visibilitychange' });
		env.flushRaf();
		assert.equal(ro.targets.has(creative), true);

		ro.triggerSize(creative, 30, 30);
		assert.deepEqual(states, []);

		ro.triggerSize(creative, 300, 250);
		assert.deepEqual(states, [true]);

		stop();
		assert.equal(env.mutationRecords[0].disconnected, true);
		assert.equal(ro.disconnected, true);
	}));

test('mountDesktopSpotlight fills via ResizeObserver, disconnects observers immediately, handles close cooldown + rewarded ad-free grant, and uses zero setInterval timers', () =>
	withDomEnv(async (env) => {
		const host = env.document.createElement('div');
		env.document.body.appendChild(host);

		const openedUrls = [];
		const mountedFrames = [];
		let loaderCallbacks = null;
		let transportDisposed = false;
		let loaderDisposed = false;

		const handle = mountDesktopSpotlight({
			host,
			bootDelayMs: 0,
			fillTimeoutMs: 5000,
			closeCooldownMs: () => 25,
			openUrl: (url, meta) => openedUrls.push({ url, meta }),
			createTransport: async () => ({
				ready: true,
				async init() {},
				async request() {
					return { body: '', headers: {}, status: 200, statusText: 'OK' };
				},
				dispose() {
					transportDisposed = true;
				},
			}),
			loadDirectModule: async () => ({
				async createDirectLoader(opts) {
					loaderCallbacks = opts;
					return {
						async mount(iframe, url) {
							let destroyed = false;
							const frame = {
								url,
								iframe,
								get destroyed() {
									return destroyed;
								},
								destroy() {
									destroyed = true;
								},
								postMessage(data) {
									iframe.contentWindow.postMessage(data);
								},
							};
							mountedFrames.push(frame);
							opts.onFrameInit?.(iframe.contentWindow, { url, isTop: true });
							return frame;
						},
						async prefetch() {},
						dispose() {
							loaderDisposed = true;
						},
					};
				},
			}),
		});

		await new Promise((r) => setTimeout(r, 10));
		assert.equal(mountedFrames.length, 1, 'slot 0 mounted');
		assert.equal(
			loaderCallbacks.obfuscateDom,
			false,
			'must disable Stomp DOM obfuscation so Google rewarded interstitial_ad_frame.js resolves dismiss-button'
		);
		const card = host.querySelector('.vo-spotlight');
		assert.ok(card);
		assert.equal(card.hidden, false);

		// Render a 300x250 creative inside slot 0: ResizeObserver marks filled and immediately disconnects.
		const slotFrame = mountedFrames[0];
		const creative = new FakeNode('IFRAME');
		slotFrame.iframe.contentDocument.body.appendChild(creative);
		env.flushRaf();
		const slotRo = env.resizeInstances.find((r) => r.targets.has(creative));
		assert.ok(slotRo, 'ResizeObserver attached to creative');
		slotRo.triggerSize(creative, 300, 250);
		assert.equal(card.classList.contains('vo-spotlight-filled'), true);
		assert.equal(slotRo.disconnected, true, 'ResizeObserver disconnected immediately on fill');

		// Support button opens SUPPORT_URL with fromAd: false.
		const supportBtn = card.querySelector('.vo-spotlight-support');
		supportBtn.click();
		assert.deepEqual(openedUrls, [{ url: 'https://fracit.al/', meta: { fromAd: false } }]);

		// Close button enters cooldown, destroys active frame, and detaches rewarded overlay while hidden.
		const closeBtn = card.querySelector('.vo-spotlight-close');
		env.document.hidden = true;
		closeBtn.click();
		assert.equal(card.hidden, true);
		assert.equal(slotFrame.destroyed, true);

		// Cooldown fires while hidden: reopen waits until document becomes visible again.
		await new Promise((r) => setTimeout(r, 40));
		assert.equal(card.hidden, true, 'stays paused while document.hidden is true');

		env.document.hidden = false;
		env.document.dispatchEvent({ type: 'visibilitychange' });
		await new Promise((r) => setTimeout(r, 10));
		assert.equal(card.hidden, false, 'reopens when document becomes visible');

		// Wait for rewarded preload mount, then simulate GPT rewarded flow granting 1 hour ad-free.
		await new Promise((r) => setTimeout(r, 230));
		const rewardFrame = mountedFrames.find((f) => f.url.includes('slot=rewarded'));
		assert.ok(rewardFrame, 'rewarded frame mounted after reopen');

		const rewardWin = rewardFrame.iframe.contentWindow;
		const gptListeners = new Map();
		rewardWin.__frAdBridge = (detail) => loaderCallbacks.onFrameMessage(detail, rewardFrame);
		rewardWin.googletag = rewardWin.googletag || { cmd: [] };
		rewardWin.googletag.pubads = () => ({
			addEventListener(type, fn) {
				const list = gptListeners.get(type) ?? [];
				list.push(fn);
				gptListeners.set(type, list);
			},
			refresh() {},
		});
		for (const fn of rewardWin.googletag.cmd) fn();

		const fakeSlot = { id: 'reward-1' };
		for (const fn of gptListeners.get('rewardedSlotReady') ?? []) {
			fn({ slot: fakeSlot, makeRewardedVisible: () => true });
		}

		const rewardBtn = card.querySelector('.vo-spotlight-reward');
		assert.equal(rewardBtn.hidden, false, 'reward button shown when rewardedSlotReady fires');
		rewardBtn.click();

		for (const fn of gptListeners.get('rewardedSlotGranted') ?? []) fn({ slot: fakeSlot });
		for (const fn of gptListeners.get('rewardedSlotClosed') ?? []) fn({ slot: fakeSlot });

		assert.equal(card.hidden, true, 'card hidden during ad-free hour');
		assert.ok(Number(env.localStorage.getItem('fr:adFreeUntil')) > Date.now());
		assert.equal(loaderDisposed, true, 'DirectLoader disposed on ad-free transition');
		assert.equal(transportDisposed, true, 'Worker transport disposed on ad-free transition');
		assert.equal(env.getIntervalCount(), 0, 'zero setInterval calls used');

		handle.dismiss();
		assert.equal(card.parentNode, null);
	}));

test('mountDesktopSpotlight rotates empty slots into built-in house fallback cards', () =>
	withDomEnv(async (env) => {
		const host = env.document.createElement('div');
		env.document.body.appendChild(host);
		let loaderCallbacks = null;
		const mountedUrls = [];

		const handle = mountDesktopSpotlight({
			host,
			bootDelayMs: 0,
			openUrl: () => {},
			createTransport: async () => ({
				ready: true,
				async init() {},
				async request() {
					return { body: '', headers: {}, status: 200, statusText: 'OK' };
				},
			}),
			loadDirectModule: async () => ({
				async createDirectLoader(opts) {
					loaderCallbacks = opts;
					return {
						async mount(_iframe, url) {
							mountedUrls.push(url);
							return { destroy() {} };
						},
						async prefetch() {},
						dispose() {},
					};
				},
			}),
		});

		await new Promise((r) => setTimeout(r, 10));
		assert.ok(mountedUrls[0]?.includes('slot=left-rail-1'));
		loaderCallbacks.onFrameMessage({ state: 'empty' });
		await new Promise((r) => setTimeout(r, 10));
		assert.ok(mountedUrls[1]?.includes('slot=mobile-unit-tabs'));
		loaderCallbacks.onFrameMessage({ state: 'empty' });

		const fallback = host.querySelector('.vo-spotlight-fallback');
		assert.ok(fallback, 'renders house fallback card after all slots report empty');
		handle.dismiss();
	}));

test('static checks: no setInterval in desktopSpotlight.ts, light/dark GTK CSS support, and valid startup-rewrite-tiny11.json schema', () => {
	const tsSrc = fs.readFileSync(path.join(repoRoot, 'src/dom/desktopSpotlight.ts'), 'utf8');
	const cssSrc = fs.readFileSync(path.join(repoRoot, 'src/dom/desktopSpotlight.css'), 'utf8');
	const tiny11Raw = fs.readFileSync(path.join(repoRoot, 'tooling/data/startup-rewrite-tiny11.json'), 'utf8');

	assert.equal(/\bsetInterval\b/.test(tsSrc), false, 'desktopSpotlight.ts must not use setInterval polling');
	assert.equal(/attributes\s*:\s*true/.test(tsSrc), false, 'MutationObserver must not enable attributes:true spam');
	assert.ok(cssSrc.includes("html[data-gtk-palette='light'] .vo-spotlight"), 'light GTK palette rules present');
	assert.ok(cssSrc.includes('color-scheme: dark'), 'dark default color-scheme present');

	for (const [name, content] of [
		['desktopSpotlight.ts', tsSrc],
		['desktopSpotlight.css', cssSrc],
		['startup-rewrite-tiny11.json', tiny11Raw],
	]) {
		assert.equal(/[\u2013\u2014\u2018\u2019\u201c\u201d\u2026]/.test(content), false, `${name} contains forbidden punctuation`);
	}

	const plan = JSON.parse(tiny11Raw);
	assert.equal(plan.os, 'tiny11');
	assert.ok(Array.isArray(plan.edits) && plan.edits.length >= 20);

	const protectedServices = new Set([
		'dcomlaunch',
		'rpcss',
		'rpceptmapper',
		'lsm',
		'systemeventsbroker',
		'brokerinfrastructure',
		'coremessagingregistrar',
		'staterepository',
		'textinputmanagementservice',
		'themes',
		'usermanager',
		'profsvc',
		'eventsystem',
		'sens',
		'fontcache',
		'dispbrokerdesktopsvc',
		'audioendpointbuilder',
		'audiosrv',
		'power',
		'schedule',
		'shellhwdetection',
		'wpnservice',
		'wpnuserservice',
		'nsi',
		'dhcp',
		'dnscache',
		'iphlpsvc',
		'wcmsvc',
		'bfe',
		'mpssvc',
		'lanmanworkstation',
		'lanmanserver',
		'cryptsvc',
	]);
	const validHives = new Set(['SYSTEM', 'SOFTWARE', 'DEFAULT']);

	for (const edit of plan.edits) {
		assert.equal(typeof edit.why, 'string');
		assert.ok(edit.why.length > 0);
		if (edit.op === 'service-start') {
			assert.equal(typeof edit.service, 'string');
			assert.ok([2, 3, 4].includes(edit.start));
			assert.equal(
				protectedServices.has(edit.service.toLowerCase()),
				false,
				`must not touch shell/network service ${edit.service}`
			);
		} else if (edit.op === 'reg-dword') {
			assert.ok(validHives.has(edit.hive) || edit.hive.startsWith('NTUSER:'));
			assert.equal(typeof edit.key, 'string');
			assert.equal(typeof edit.value, 'string');
			assert.equal(typeof edit.data, 'number');
		} else if (edit.op === 'reg-delete-value') {
			assert.ok(validHives.has(edit.hive) || edit.hive.startsWith('NTUSER:'));
			assert.equal(typeof edit.key, 'string');
			assert.equal(typeof edit.value, 'string');
		} else {
			assert.fail(`unexpected op ${edit.op} in startup-rewrite-tiny11.json`);
		}
	}

	assert.ok(typeof installRewardedFrameHooks === 'function');
});
