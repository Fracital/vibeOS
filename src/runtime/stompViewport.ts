// No-iframe DOM virtualization and scoped CSS viewport mount helper (<stomp-viewport>)
// for vibeOS. Uses closed Shadow DOM + adoptedStyleSheets + CSS containment + all: initial
// reset so guest apps and vibeOS desktop chrome stay completely separated.
// Zero side effects on import: registers nothing and touches no DOM until mountStompViewport().

import {
	StompRealm,
	type StompBoundaryValue,
	type StompObserverHandle,
	type StompRealmOptions,
} from './stompRealmCore';

export interface StompViewportStats {
	activeViewports: number;
	activeShadowRoots: number;
	frozenViewports: number;
	activeWorkers: number;
}

export interface StompViewportSheetLike {
	cssText?: string;
	replaceSync?(text: string): void;
}

export interface StompViewportShadowRootLike {
	adoptedStyleSheets?: StompViewportSheetLike[];
	appendChild(node: unknown): unknown;
	removeChild?(node: unknown): unknown;
	querySelector?(selector: string): unknown;
	querySelectorAll?(selector: string): ArrayLike<unknown>;
	innerHTML?: string;
}

export interface StompViewportElementLike {
	tagName?: string;
	style?: Record<string, string>;
	shadowRoot?: unknown;
	setAttribute(name: string, value: string): void;
	removeAttribute?(name: string): void;
	getAttribute?(name: string): string | null;
	attachShadow(init: { mode: 'closed' | 'open' }): StompViewportShadowRootLike;
	appendChild(node: unknown): unknown;
	remove?(): void;
	parentNode?: { removeChild(node: unknown): unknown } | null;
	ownerDocument?: StompViewportDocumentLike | null;
	className?: string;
	innerHTML?: string;
	querySelector?(selector: string): unknown;
	querySelectorAll?(selector: string): ArrayLike<unknown>;
}

export interface StompViewportDocumentLike {
	createElement(tagName: string): StompViewportElementLike;
}

export interface StompViewportOptions {
	id?: string;
	html?: string;
	stylesheets?: string[];
	realm?: StompRealm | StompRealmOptions | false;
	document?: StompViewportDocumentLike;
}

export interface StompWindowLifecycleTarget {
	// Electron BrowserWindow EventEmitter style
	on?(event: string, listener: (...args: unknown[]) => void): unknown;
	off?(event: string, listener: (...args: unknown[]) => void): unknown;
	removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
	// vibeOS DesktopWindow style
	onStateChange?(listener: (state: { maximized: boolean; focused: boolean; minimized?: boolean }) => void): () => void;
}

export interface StompViewportHandle {
	readonly id: string;
	readonly hostElement: StompViewportElementLike;
	readonly realm: StompRealm | null;
	setHTML(html: string): void;
	setStyleSheets(cssTexts: string[]): void;
	addStyleSheet(cssText: string): string;
	getAdoptedStyleSheetTexts(): string[];
	querySelector(selector: string): unknown;
	querySelectorAll(selector: string): unknown[];
	evaluate(sourceText: string): StompBoundaryValue;
	freeze(): void;
	unfreeze(): void;
	isFrozen(): boolean;
	isDisposed(): boolean;
	registerObserver(observer: StompObserverHandle): () => void;
	bindWindowLifecycle(target: StompWindowLifecycleTarget): () => void;
	dispose(): void;
}

const activeViewportsSet = new Set<StompViewportHandle>();
const activeShadowRootsSet = new Set<StompViewportShadowRootLike>();
const frozenViewportsSet = new Set<StompViewportHandle>();
let nextViewportSeq = 1;
let customElementRegistered = false;

const BASE_ISOLATION_CSS = [
	':host {',
	'\tdisplay: block;',
	'\twidth: 100%;',
	'\theight: 100%;',
	'\tcontain: layout style paint;',
	'\tisolation: isolate;',
	'}',
	'.stomp-viewport-root {',
	'\tall: initial;',
	'\tdisplay: block;',
	'\twidth: 100%;',
	'\theight: 100%;',
	'\tcontain: layout style paint;',
	'\tisolation: isolate;',
	'\tbox-sizing: border-box;',
	'}',
	'.stomp-html, .stomp-body {',
	'\tdisplay: block;',
	'\twidth: 100%;',
	'\theight: 100%;',
	'\tmargin: 0;',
	'\tpadding: 0;',
	'\tbox-sizing: border-box;',
	'}',
].join('\n');

function ensureStompViewportElementRegistered(): void {
	if (customElementRegistered) return;
	if (typeof customElements === 'undefined' || typeof HTMLElement === 'undefined') {
		return;
	}
	try {
		if (!customElements.get('stomp-viewport')) {
			class StompViewportElement extends HTMLElement {}
			customElements.define('stomp-viewport', StompViewportElement);
		}
		customElementRegistered = true;
	} catch {
		// Ignore duplicate registration or restricted customElements contexts.
	}
}

function createAdoptableStyleSheet(cssText: string): StompViewportSheetLike {
	if (typeof CSSStyleSheet === 'function') {
		try {
			const sheet = new CSSStyleSheet();
			if (typeof sheet.replaceSync === 'function') {
				sheet.replaceSync(cssText);
				return sheet as unknown as StompViewportSheetLike;
			}
		} catch {
			// Fall back to lightweight sheet object in non-browser DOM environments.
		}
	}
	return {
		cssText,
		replaceSync(next: string) {
			this.cssText = next;
		},
	};
}

function stripHostContext(css: string): string {
	let result = '';
	let i = 0;
	const token = ':host-context(';
	while (i < css.length) {
		const idx = css.indexOf(token, i);
		if (idx === -1) {
			result += css.slice(i);
			break;
		}
		result += css.slice(i, idx) + ':host';
		let depth = 1;
		let j = idx + token.length;
		while (j < css.length && depth > 0) {
			if (css[j] === '(') depth++;
			else if (css[j] === ')') depth--;
			j++;
		}
		i = j;
	}
	return result;
}

const NESTED_RULE_AT_RULES = /^@(?:media|supports|container|layer|document|scope)\b/i;

// Rewrite guest CSS so document-level selectors and @keyframes are strictly scoped
// to this viewport instance and cannot collide with host chrome or sibling viewports.
export function scopeViewportCSS(css: string, instanceId: string): string {
	let out = String(css);
	const safeId = instanceId.replace(/[^A-Za-z0-9_-]/g, '_');

	// Neutralize :host-context(...) attempts (including nested parens) to probe host desktop classes.
	out = stripHostContext(out);

	// Collect and namespace @keyframes names.
	const keyframeNames = new Set<string>();
	out = out.replace(/@(-webkit-)?keyframes\s+([A-Za-z_-][A-Za-z0-9_-]*)/g, (_m, prefix: string | undefined, name: string) => {
		keyframeNames.add(name);
		return `@${prefix ?? ''}keyframes ${safeId}-${name}`;
	});

	if (keyframeNames.size > 0) {
		for (const name of keyframeNames) {
			const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
			const animDeclRe = new RegExp(`(animation(?:-name)?\\s*:[^;{}]*?)\\b${escaped}\\b`, 'g');
			out = out.replace(animDeclRe, `$1${safeId}-${name}`);
		}
	}

	// Rewrite selector blocks (including nested rules inside @media/@supports/@container/@layer/@scope)
	// without touching property declarations or @keyframes bodies.
	const rewriteSelector = (sel: string): string => {
		let s = sel;
		s = s.replace(/:root\b/g, ':host, .stomp-viewport-root');
		s = s.replace(/(^|[\s,>+~(])html(?=[\s,>+~.:#[\]{)]|$)/g, '$1.stomp-html');
		s = s.replace(/(^|[\s,>+~(])body(?=[\s,>+~.:#[\]{)]|$)/g, '$1.stomp-body');
		return s;
	};

	const rewriteBlock = (source: string): string => {
		let res = '';
		let buf = '';
		let i = 0;
		while (i < source.length) {
			const ch = source[i];
			if (ch === '{') {
				// Find the matching closing brace for this block.
				let depth = 1;
				let j = i + 1;
				while (j < source.length && depth > 0) {
					if (source[j] === '{') depth++;
					else if (source[j] === '}') depth--;
					j++;
				}
				const body = source.slice(i + 1, depth === 0 ? j - 1 : j);
				const trimmed = buf.trimStart();
				if (trimmed.startsWith('@')) {
					if (NESTED_RULE_AT_RULES.test(trimmed)) {
						res += buf + '{' + rewriteBlock(body) + (depth === 0 ? '}' : '');
					} else {
						res += buf + '{' + body + (depth === 0 ? '}' : '');
					}
				} else {
					res += rewriteSelector(buf) + '{' + body + (depth === 0 ? '}' : '');
				}
				buf = '';
				i = j;
			} else {
				buf += ch;
				i++;
			}
		}
		if (buf) {
			res += buf;
		}
		return res;
	};

	return rewriteBlock(out);
}

export function mountStompViewport(
	container: StompViewportElementLike,
	options: StompViewportOptions = {},
): StompViewportHandle {
	if (!container || typeof container.appendChild !== 'function') {
		throw new TypeError('mountStompViewport requires a valid DOM container element');
	}

	ensureStompViewportElementRegistered();

	const doc: StompViewportDocumentLike | null =
		options.document ??
		container.ownerDocument ??
		(typeof document !== 'undefined' ? (document as unknown as StompViewportDocumentLike) : null);

	if (!doc || typeof doc.createElement !== 'function') {
		throw new TypeError('mountStompViewport requires a Document to create <stomp-viewport>');
	}

	const id = options.id ?? `stomp-vp-${nextViewportSeq++}`;
	const hostElement = doc.createElement('stomp-viewport');
	hostElement.setAttribute('data-stomp-viewport-id', id);
	if (hostElement.style) {
		hostElement.style.display = 'block';
		hostElement.style.width = '100%';
		hostElement.style.height = '100%';
		hostElement.style.contain = 'layout style paint';
		hostElement.style.isolation = 'isolate';
	}

	// Closed ShadowRoot ensures host scripts and guest scripts cannot traverse each other's trees.
	const shadowRoot = hostElement.attachShadow({ mode: 'closed' });
	activeShadowRootsSet.add(shadowRoot);

	const rootEl = doc.createElement('div');
	rootEl.className = 'stomp-viewport-root';
	rootEl.setAttribute('class', 'stomp-viewport-root');

	const htmlEl = doc.createElement('div');
	htmlEl.className = 'stomp-html';
	htmlEl.setAttribute('class', 'stomp-html');

	const bodyEl = doc.createElement('div');
	bodyEl.className = 'stomp-body';
	bodyEl.setAttribute('class', 'stomp-body');

	htmlEl.appendChild(bodyEl);
	rootEl.appendChild(htmlEl);
	shadowRoot.appendChild(rootEl);

	const adoptedTexts: string[] = [BASE_ISOLATION_CSS];
	const adoptedSheets: StompViewportSheetLike[] = [createAdoptableStyleSheet(BASE_ISOLATION_CSS)];

	const applyAdoptedSheets = (): void => {
		if (shadowRoot) {
			shadowRoot.adoptedStyleSheets = [...adoptedSheets];
		}
	};

	if (options.stylesheets && options.stylesheets.length > 0) {
		for (const rawCss of options.stylesheets) {
			const scoped = scopeViewportCSS(rawCss, id);
			adoptedTexts.push(scoped);
			adoptedSheets.push(createAdoptableStyleSheet(scoped));
		}
	}
	applyAdoptedSheets();

	if (options.html !== undefined) {
		bodyEl.innerHTML = options.html;
	}

	container.appendChild(hostElement);

	let ownsRealm = false;
	let realm: StompRealm | null = null;
	if (options.realm instanceof StompRealm) {
		realm = options.realm;
	} else if (options.realm !== false) {
		realm = new StompRealm({
			...(options.realm ?? {}),
			name: options.realm?.name ?? id,
		});
		ownsRealm = true;
	}

	const lifecycleCleanups = new Set<() => void>();
	const viewportObservers = new Set<StompObserverHandle>();
	let frozen = false;
	let disposed = false;

	const handle: StompViewportHandle = {
		id,
		hostElement,
		get realm(): StompRealm | null {
			return realm;
		},

		setHTML(html: string): void {
			if (disposed) {
				throw new TypeError('Cannot setHTML on a disposed StompViewport');
			}
			bodyEl.innerHTML = String(html);
		},

		setStyleSheets(cssTexts: string[]): void {
			if (disposed) {
				throw new TypeError('Cannot setStyleSheets on a disposed StompViewport');
			}
			adoptedTexts.length = 1;
			adoptedSheets.length = 1;
			for (const rawCss of cssTexts) {
				const scoped = scopeViewportCSS(rawCss, id);
				adoptedTexts.push(scoped);
				adoptedSheets.push(createAdoptableStyleSheet(scoped));
			}
			applyAdoptedSheets();
		},

		addStyleSheet(cssText: string): string {
			if (disposed) {
				throw new TypeError('Cannot addStyleSheet on a disposed StompViewport');
			}
			const scoped = scopeViewportCSS(cssText, id);
			adoptedTexts.push(scoped);
			adoptedSheets.push(createAdoptableStyleSheet(scoped));
			applyAdoptedSheets();
			return scoped;
		},

		getAdoptedStyleSheetTexts(): string[] {
			return [...adoptedTexts];
		},

		querySelector(selector: string): unknown {
			if (disposed) return null;
			if (typeof bodyEl.querySelector === 'function') {
				return bodyEl.querySelector(selector);
			}
			if (typeof shadowRoot.querySelector === 'function') {
				return shadowRoot.querySelector(selector);
			}
			return null;
		},

		querySelectorAll(selector: string): unknown[] {
			if (disposed) return [];
			if (typeof bodyEl.querySelectorAll === 'function') {
				return Array.from(bodyEl.querySelectorAll(selector));
			}
			if (typeof shadowRoot.querySelectorAll === 'function') {
				return Array.from(shadowRoot.querySelectorAll(selector));
			}
			return [];
		},

		evaluate(sourceText: string): StompBoundaryValue {
			if (disposed || !realm) {
				throw new TypeError('StompViewport has no active StompRealm');
			}
			return realm.evaluate(sourceText);
		},

		freeze(): void {
			if (disposed || frozen) return;
			frozen = true;
			frozenViewportsSet.add(handle);
			hostElement.setAttribute('data-stomp-frozen', 'true');
			if (hostElement.style) {
				hostElement.style.contentVisibility = 'hidden';
			}
			for (const obs of [...viewportObservers]) {
				try {
					obs.pause?.();
				} catch {
					// Ignore observer pause errors during freeze.
				}
			}
			realm?.freeze();
		},

		unfreeze(): void {
			if (disposed || !frozen) return;
			frozen = false;
			frozenViewportsSet.delete(handle);
			hostElement.removeAttribute?.('data-stomp-frozen');
			if (hostElement.style) {
				hostElement.style.contentVisibility = 'visible';
			}
			for (const obs of [...viewportObservers]) {
				try {
					obs.resume?.();
				} catch {
					// Ignore observer resume errors during unfreeze.
				}
			}
			realm?.unfreeze();
		},

		isFrozen(): boolean {
			return frozen;
		},

		isDisposed(): boolean {
			return disposed;
		},

		registerObserver(observer: StompObserverHandle): () => void {
			if (disposed) {
				try {
					observer.disconnect();
				} catch {
					// Ignore observer teardown errors on disposed viewport.
				}
				return () => undefined;
			}
			viewportObservers.add(observer);
			if (frozen) {
				try {
					observer.pause?.();
				} catch {
					// Ignore observer pause errors.
				}
			}
			return () => {
				viewportObservers.delete(observer);
			};
		},

		bindWindowLifecycle(target: StompWindowLifecycleTarget): () => void {
			if (disposed) return () => undefined;
			const unsubs: Array<() => void> = [];

			if (typeof target.on === 'function') {
				const onFreeze = () => handle.freeze();
				const onUnfreeze = () => handle.unfreeze();
				const onClose = () => handle.dispose();
				target.on('minimize', onFreeze);
				target.on('hide', onFreeze);
				target.on('restore', onUnfreeze);
				target.on('show', onUnfreeze);
				target.on('closed', onClose);
				unsubs.push(() => {
					const remove = target.off?.bind(target) ?? target.removeListener?.bind(target);
					if (!remove) return;
					remove('minimize', onFreeze);
					remove('hide', onFreeze);
					remove('restore', onUnfreeze);
					remove('show', onUnfreeze);
					remove('closed', onClose);
				});
			}

			if (typeof target.onStateChange === 'function') {
				const unsubState = target.onStateChange((state) => {
					if (state.minimized === true) {
						handle.freeze();
					} else if (state.focused || state.minimized === false) {
						handle.unfreeze();
					}
				});
				if (typeof unsubState === 'function') {
					unsubs.push(unsubState);
				}
			}

			const cleanup = () => {
				for (const fn of unsubs) {
					try {
						fn();
					} catch {
						// Ignore listener teardown errors.
					}
				}
				unsubs.length = 0;
				lifecycleCleanups.delete(cleanup);
			};
			lifecycleCleanups.add(cleanup);
			return cleanup;
		},

		dispose(): void {
			if (disposed) return;
			disposed = true;
			frozen = false;
			frozenViewportsSet.delete(handle);

			for (const cleanup of [...lifecycleCleanups]) {
				cleanup();
			}
			lifecycleCleanups.clear();

			for (const obs of [...viewportObservers]) {
				try {
					obs.disconnect();
				} catch {
					// Ignore observer disconnect errors during teardown.
				}
			}
			viewportObservers.clear();

			if (ownsRealm && realm) {
				realm.dispose();
			}
			realm = null;

			adoptedTexts.length = 0;
			adoptedSheets.length = 0;
			shadowRoot.adoptedStyleSheets = [];
			bodyEl.innerHTML = '';
			if (typeof rootEl.remove === 'function') {
				rootEl.remove();
			} else if (typeof shadowRoot.removeChild === 'function') {
				shadowRoot.removeChild(rootEl);
			}

			if (typeof hostElement.remove === 'function') {
				hostElement.remove();
			} else if (hostElement.parentNode) {
				hostElement.parentNode.removeChild(hostElement);
			}

			activeShadowRootsSet.delete(shadowRoot);
			activeViewportsSet.delete(handle);
		},
	};

	activeViewportsSet.add(handle);
	return handle;
}

export function getViewportStats(): StompViewportStats {
	return {
		activeViewports: activeViewportsSet.size,
		activeShadowRoots: activeShadowRootsSet.size,
		frozenViewports: frozenViewportsSet.size,
		activeWorkers: 0,
	};
}

export default {
	mountStompViewport,
	getViewportStats,
	scopeViewportCSS,
};
