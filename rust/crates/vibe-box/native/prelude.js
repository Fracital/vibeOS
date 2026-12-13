// vibeNative prelude: the browser globals (DOM, CSSOM subset, events, timers, canvas 2D, fetch,
// storage) over the host functions in rust/crates/vibe-box/src/native/rt.rs (`__vn`). Every DOM
// node is a lexbor node of the app's vibe-html document; wrappers are cached per node id.
// docs/VIBENATIVE_RUNTIME.md lists what is implemented.
(() => {
'use strict';
const vn = globalThis.__vn;
const G = globalThis;
G.window = G;
G.self = G;
G.top = G;
G.parent = G;
G.frames = G;

// ---- console
const fmt = (a) => a.map((x) => {
	if (typeof x === 'string') return x;
	if (x instanceof Error) return x.stack || String(x);
	try { return typeof x === 'object' ? JSON.stringify(x) : String(x); } catch { return String(x); }
}).join(' ');
const timers0 = new Map();
G.console = {
	log: (...a) => vn.print('', fmt(a)),
	info: (...a) => vn.print('', fmt(a)),
	debug: (...a) => { if (G.__vnDebug) vn.print('debug', fmt(a)); },
	warn: (...a) => vn.print('warn', fmt(a)),
	error: (...a) => vn.print('error', fmt(a)),
	trace: (...a) => vn.print('trace', fmt(a) + '\n' + new Error().stack),
	assert: (c, ...a) => { if (!c) vn.print('assert', fmt(a)); },
	dir: (...a) => vn.print('', fmt(a)),
	table: (...a) => vn.print('', fmt(a)),
	group: () => {}, groupCollapsed: () => {}, groupEnd: () => {},
	time: (l = 'default') => timers0.set(l, vn.now()),
	timeEnd: (l = 'default') => vn.print('', l + ': ' + (vn.now() - (timers0.get(l) || 0)).toFixed(1) + ' ms'),
	count: () => {},
};
const report = (e) => {
	try {
		if (typeof G.onerror === 'function') G.onerror(String(e && e.message || e), '', 0, 0, e);
	} catch {}
	vn.print('error', (e && e.stack) || String(e));
};
G.reportError = report;

// ---- microtasks, timers, animation frames
G.queueMicrotask = (fn) => { Promise.resolve().then(() => { try { fn(); } catch (e) { report(e); } }); };
let timerSeq = 0;
const timers = new Map();
const addTimer = (fn, ms, args, repeat) => {
	const id = ++timerSeq;
	ms = Math.max(0, Number(ms) || 0);
	timers.set(id, { fn, args, due: vn.now() + ms, ms: repeat ? Math.max(ms, 1) : 0, repeat });
	return id;
};
G.setTimeout = (fn, ms, ...args) => addTimer(fn, ms, args, false);
G.setInterval = (fn, ms, ...args) => addTimer(fn, ms, args, true);
G.clearTimeout = G.clearInterval = (id) => { timers.delete(id); };
G.setImmediate = (fn, ...args) => addTimer(fn, 0, args, false);
G.clearImmediate = G.clearTimeout;
G.requestIdleCallback = (fn) => addTimer(() => fn({ didTimeout: false, timeRemaining: () => 10 }), 1, [], false);
G.cancelIdleCallback = G.clearTimeout;
G.__vnTick = (now) => {
	const due = [];
	for (const [id, t] of timers) if (t.due <= now) due.push([id, t]);
	due.sort((a, b) => a[1].due - b[1].due || a[0] - b[0]);
	for (const [id, t] of due) {
		if (!timers.has(id)) continue;
		if (t.repeat) t.due = Math.max(t.due + t.ms, now); else timers.delete(id);
		try {
			if (typeof t.fn === 'function') t.fn(...t.args); else (0, eval)(String(t.fn));
		} catch (e) { report(e); }
	}
	let next = -1;
	for (const t of timers.values()) if (next < 0 || t.due < next) next = t.due;
	return next;
};
let rafSeq = 0;
let rafs = new Map();
G.requestAnimationFrame = (fn) => { const id = ++rafSeq; rafs.set(id, fn); vn.wantRaf(); return id; };
G.cancelAnimationFrame = (id) => { rafs.delete(id); };
const frameHooks = [];
G.__vnRaf = (now) => {
	const run = rafs;
	rafs = new Map();
	for (const fn of run.values()) { try { fn(now); } catch (e) { report(e); } }
	for (const h of frameHooks) { try { h(now); } catch (e) { report(e); } }
};
G.performance = {
	now: () => vn.now(),
	timeOrigin: Date.now() - vn.now(),
	mark: () => {}, measure: () => {}, clearMarks: () => {}, clearMeasures: () => {},
	getEntriesByName: () => [], getEntriesByType: () => [], getEntries: () => [],
	memory: { usedJSHeapSize: 0, totalJSHeapSize: 0, jsHeapSizeLimit: 0 },
};

// ---- events
class Event {
	constructor(type, init = {}) {
		this.type = String(type);
		this.bubbles = !!init.bubbles;
		this.cancelable = !!init.cancelable;
		this.composed = !!init.composed;
		this.defaultPrevented = false;
		this.target = null;
		this.currentTarget = null;
		this.eventPhase = 0;
		this.timeStamp = vn.now();
		this.isTrusted = false;
		this._stop = false;
		this._stopNow = false;
		this._path = null;
	}
	preventDefault() { if (this.cancelable && !this._passive) this.defaultPrevented = true; }
	stopPropagation() { this._stop = true; }
	stopImmediatePropagation() { this._stop = true; this._stopNow = true; }
	composedPath() { return this._path ? this._path.slice() : []; }
	get returnValue() { return !this.defaultPrevented; }
	set returnValue(v) { if (!v) this.preventDefault(); }
	get srcElement() { return this.target; }
	get cancelBubble() { return this._stop; }
	set cancelBubble(v) { if (v) this._stop = true; }
}
Event.NONE = 0; Event.CAPTURING_PHASE = 1; Event.AT_TARGET = 2; Event.BUBBLING_PHASE = 3;
class CustomEvent extends Event { constructor(t, i = {}) { super(t, i); this.detail = i.detail ?? null; } }
class UIEvent extends Event { constructor(t, i = {}) { super(t, i); this.view = G; this.detail = i.detail ?? 0; } }
class MouseEvent extends UIEvent {
	constructor(t, i = {}) {
		super(t, i);
		this.clientX = i.clientX ?? 0; this.clientY = i.clientY ?? 0;
		this.screenX = i.screenX ?? this.clientX; this.screenY = i.screenY ?? this.clientY;
		this.button = i.button ?? 0; this.buttons = i.buttons ?? 0;
		this.ctrlKey = !!i.ctrlKey; this.shiftKey = !!i.shiftKey; this.altKey = !!i.altKey; this.metaKey = !!i.metaKey;
		this.movementX = i.movementX ?? 0; this.movementY = i.movementY ?? 0;
		this.relatedTarget = i.relatedTarget ?? null;
	}
	get pageX() { return this.clientX; }
	get pageY() { return this.clientY; }
	get x() { return this.clientX; }
	get y() { return this.clientY; }
	get offsetX() { const r = this.target && this.target.getBoundingClientRect ? this.target.getBoundingClientRect() : { left: 0 }; return this.clientX - r.left; }
	get offsetY() { const r = this.target && this.target.getBoundingClientRect ? this.target.getBoundingClientRect() : { top: 0 }; return this.clientY - r.top; }
	getModifierState(k) { return { Control: this.ctrlKey, Shift: this.shiftKey, Alt: this.altKey, Meta: this.metaKey }[k] || false; }
}
class PointerEvent extends MouseEvent {
	constructor(t, i = {}) {
		super(t, i);
		this.pointerId = i.pointerId ?? 1; this.pointerType = i.pointerType ?? 'mouse'; this.isPrimary = i.isPrimary ?? true;
		this.width = 1; this.height = 1; this.pressure = i.pressure ?? (this.buttons ? 0.5 : 0); this.tiltX = 0; this.tiltY = 0;
	}
	getCoalescedEvents() { return [this]; }
	getPredictedEvents() { return []; }
}
class WheelEvent extends MouseEvent {
	constructor(t, i = {}) { super(t, i); this.deltaX = i.deltaX ?? 0; this.deltaY = i.deltaY ?? 0; this.deltaZ = 0; this.deltaMode = i.deltaMode ?? 0; }
}
WheelEvent.DOM_DELTA_PIXEL = 0; WheelEvent.DOM_DELTA_LINE = 1; WheelEvent.DOM_DELTA_PAGE = 2;
const legacyKeyCodes = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8, Delete: 46, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, PageUp: 33, PageDown: 34, Insert: 45, Shift: 16, Control: 17, Alt: 18, Meta: 91, ' ': 32, CapsLock: 20 };
class KeyboardEvent extends UIEvent {
	constructor(t, i = {}) {
		super(t, i);
		this.key = i.key ?? ''; this.code = i.code ?? ''; this.location = i.location ?? 0;
		this.ctrlKey = !!i.ctrlKey; this.shiftKey = !!i.shiftKey; this.altKey = !!i.altKey; this.metaKey = !!i.metaKey;
		this.repeat = !!i.repeat; this.isComposing = false;
		let kc = i.keyCode;
		if (kc == null) {
			kc = legacyKeyCodes[this.key];
			if (kc == null && this.key.length === 1) kc = this.key.toUpperCase().charCodeAt(0);
			if (kc == null && /^F\d+$/.test(this.key)) kc = 111 + Number(this.key.slice(1));
		}
		this.keyCode = kc || 0;
		this.which = this.keyCode;
		this.charCode = t === 'keypress' && this.key.length === 1 ? this.key.charCodeAt(0) : 0;
	}
	getModifierState(k) { return { Control: this.ctrlKey, Shift: this.shiftKey, Alt: this.altKey, Meta: this.metaKey }[k] || false; }
}
KeyboardEvent.DOM_KEY_LOCATION_STANDARD = 0;
class FocusEvent extends UIEvent { constructor(t, i = {}) { super(t, i); this.relatedTarget = i.relatedTarget ?? null; } }
class InputEvent extends UIEvent { constructor(t, i = {}) { super(t, i); this.data = i.data ?? null; this.inputType = i.inputType ?? ''; this.isComposing = false; } }
class MessageEvent extends Event { constructor(t, i = {}) { super(t, i); this.data = i.data; this.origin = i.origin ?? ''; this.source = i.source ?? null; this.ports = []; } }
class ProgressEvent extends Event { constructor(t, i = {}) { super(t, i); this.loaded = i.loaded ?? 0; this.total = i.total ?? 0; this.lengthComputable = !!i.lengthComputable; } }
class ErrorEvent extends Event { constructor(t, i = {}) { super(t, i); this.message = i.message ?? ''; this.error = i.error ?? null; } }
class PromiseRejectionEvent extends Event { constructor(t, i = {}) { super(t, i); this.promise = i.promise; this.reason = i.reason; } }
class DragEvent extends MouseEvent { constructor(t, i = {}) { super(t, i); this.dataTransfer = i.dataTransfer ?? null; } }
class TouchEvent extends UIEvent { constructor(t, i = {}) { super(t, i); this.touches = []; this.targetTouches = []; this.changedTouches = []; } }
class ClipboardEvent extends Event { constructor(t, i = {}) { super(t, i); this.clipboardData = i.clipboardData ?? null; } }
class AnimationEvent extends Event { constructor(t, i = {}) { super(t, i); this.animationName = i.animationName ?? ''; } }
class TransitionEvent extends Event { constructor(t, i = {}) { super(t, i); this.propertyName = i.propertyName ?? ''; } }
Object.assign(G, { Event, CustomEvent, UIEvent, MouseEvent, PointerEvent, WheelEvent, KeyboardEvent, FocusEvent, InputEvent, MessageEvent, ProgressEvent, ErrorEvent, PromiseRejectionEvent, DragEvent, TouchEvent, ClipboardEvent, AnimationEvent, TransitionEvent });

const inlineHandlers = new Map();
class EventTarget {
	addEventListener(type, fn, opts) {
		if (!fn) return;
		const capture = typeof opts === 'boolean' ? opts : !!(opts && opts.capture);
		const once = !!(opts && typeof opts === 'object' && opts.once);
		const passive = !!(opts && typeof opts === 'object' && opts.passive);
		const signal = opts && typeof opts === 'object' ? opts.signal : null;
		if (signal && signal.aborted) return;
		const l = this._l || (this._l = new Map());
		let arr = l.get(type);
		if (!arr) l.set(type, (arr = []));
		if (arr.some((x) => x.fn === fn && x.capture === capture)) return;
		const ent = { fn, capture, once, passive };
		arr.push(ent);
		if (signal) signal.addEventListener('abort', () => this.removeEventListener(type, fn, { capture }));
		if (this._onListen) this._onListen(type);
	}
	removeEventListener(type, fn, opts) {
		const capture = typeof opts === 'boolean' ? opts : !!(opts && opts.capture);
		const arr = this._l && this._l.get(type);
		if (!arr) return;
		const i = arr.findIndex((x) => x.fn === fn && x.capture === capture);
		if (i >= 0) arr.splice(i, 1);
	}
	dispatchEvent(ev) {
		ev.isTrusted = ev.isTrusted || false;
		return dispatch(this, ev);
	}
}
G.EventTarget = EventTarget;

const propHandler = (t, type) => {
	const h = t['_on' + type];
	if (h) return h;
	// inline on<type>="..." attributes in markup
	if (t._id && t.nodeType === 1) {
		const code = vn.getAttr(t._id, 'on' + type);
		if (code) {
			let f = inlineHandlers.get(code);
			if (!f) {
				try { f = new Function('event', code); } catch (e) { report(e); f = () => {}; }
				inlineHandlers.set(code, f);
			}
			return f;
		}
	}
	return null;
};
const invoke = (t, ev, phase) => {
	const arr = t._l && t._l.get(ev.type);
	const capturePhase = phase === 1;
	ev.currentTarget = t;
	ev.eventPhase = phase;
	if (arr && arr.length) {
		for (const ent of arr.slice()) {
			if (phase !== 2 && ent.capture !== capturePhase) continue;
			if (ent.once) t.removeEventListener(ev.type, ent.fn, { capture: ent.capture });
			ev._passive = ent.passive;
			try {
				if (typeof ent.fn === 'function') ent.fn.call(t, ev); else if (ent.fn && ent.fn.handleEvent) ent.fn.handleEvent(ev);
			} catch (e) { report(e); }
			ev._passive = false;
			if (ev._stopNow) return;
		}
	}
	if (phase !== 1) {
		const h = propHandler(t, ev.type);
		if (h) {
			try {
				const r = h.call(t, ev);
				if (r === false) ev.preventDefault();
			} catch (e) { report(e); }
		}
	}
};
function eventPath(target) {
	const path = [target];
	if (target._id) {
		let p = vn.parent(target._id);
		while (p) {
			path.push(wrap(p));
			p = vn.parent(p);
		}
		if (path[path.length - 1] === G.document) path.push(G);
	}
	return path;
}
function dispatch(target, ev) {
	ev.target = target;
	const path = eventPath(target);
	ev._path = path;
	for (let i = path.length - 1; i > 0 && !ev._stop; i--) invoke(path[i], ev, 1);
	if (!ev._stop) invoke(target, ev, 2);
	if (ev.bubbles) for (let i = 1; i < path.length && !ev._stop; i++) invoke(path[i], ev, 3);
	ev.currentTarget = null;
	ev.eventPhase = 0;
	return !ev.defaultPrevented;
}
const defineOn = (proto, types) => {
	for (const t of types) {
		Object.defineProperty(proto, 'on' + t, {
			get() { return this['_on' + t] || null; },
			set(v) { this['_on' + t] = typeof v === 'function' ? v : null; if (this._onListen) this._onListen(t); },
			configurable: true,
		});
	}
};
const EVENT_TYPES = ['click', 'dblclick', 'mousedown', 'mouseup', 'mousemove', 'mouseover', 'mouseout', 'mouseenter', 'mouseleave', 'contextmenu', 'wheel', 'keydown', 'keyup', 'keypress', 'focus', 'blur', 'focusin', 'focusout', 'input', 'change', 'submit', 'reset', 'scroll', 'load', 'error', 'resize', 'pointerdown', 'pointerup', 'pointermove', 'pointerover', 'pointerout', 'pointerenter', 'pointerleave', 'pointercancel', 'gotpointercapture', 'lostpointercapture', 'dragstart', 'drag', 'dragend', 'dragenter', 'dragleave', 'dragover', 'drop', 'touchstart', 'touchmove', 'touchend', 'touchcancel', 'animationend', 'animationstart', 'transitionend', 'select', 'toggle', 'paste', 'copy', 'cut', 'beforeinput', 'message', 'abort', 'close', 'cancel', 'beforeunload', 'unload', 'popstate', 'hashchange', 'visibilitychange', 'fullscreenchange', 'pointerlockchange', 'pointerlockerror', 'fullscreenerror', 'unhandledrejection', 'online', 'offline', 'storage'];
defineOn(EventTarget.prototype, EVENT_TYPES);

// ---- nodes
const wrappers = new Map();
const nodeOf = (n) => (n && n._id) || 0;
const kebab = (p) => (p.startsWith('--') ? p : p.replace(/^(webkit|moz|ms)(?=[A-Z])/, '-$1').replace(/[A-Z]/g, (m) => '-' + m.toLowerCase()));
const camel = (p) => p.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
const toNode = (x) => (x instanceof Node ? x : G.document.createTextNode(String(x)));

// MutationObserver bookkeeping: records come from the prelude's own mutation paths
const observers = [];
let moQueued = false;
let resizeDirty = false;
const mutated = () => {
	if (resizeObservers.size && !resizeDirty) { resizeDirty = true; vn.wantRaf(); }
};
const queueRecord = (target, rec) => {
	mutated();
	if (!observers.length) return;
	for (const reg of observers) {
		const o = reg.options;
		if (rec.type === 'childList' && !o.childList) continue;
		if (rec.type === 'attributes' && !(o.attributes || o.attributeFilter || o.attributeOldValue)) continue;
		if (rec.type === 'attributes' && o.attributeFilter && !o.attributeFilter.includes(rec.attributeName)) continue;
		if (rec.type === 'characterData' && !(o.characterData || o.characterDataOldValue)) continue;
		if (reg.target !== target && !(o.subtree && vn.contains(reg.target._id, target._id))) continue;
		const r = Object.assign({ target, addedNodes: [], removedNodes: [], previousSibling: null, nextSibling: null, attributeName: null, attributeNamespace: null, oldValue: null }, rec);
		if (!o.attributeOldValue && rec.type === 'attributes') r.oldValue = null;
		if (!o.characterDataOldValue && rec.type === 'characterData') r.oldValue = null;
		reg.observer._records.push(r);
	}
	if (!moQueued) {
		moQueued = true;
		Promise.resolve().then(() => {
			moQueued = false;
			const seen = new Set();
			for (const reg of observers) {
				const ob = reg.observer;
				if (seen.has(ob) || !ob._records.length) continue;
				seen.add(ob);
				const recs = ob._records;
				ob._records = [];
				try { ob._cb(recs, ob); } catch (e) { report(e); }
			}
		});
	}
};
class MutationObserver {
	constructor(cb) { this._cb = cb; this._records = []; }
	observe(target, options = {}) {
		const o = Object.assign({}, options);
		if (o.attributeFilter || o.attributeOldValue) o.attributes = true;
		if (o.characterDataOldValue) o.characterData = true;
		const i = observers.findIndex((r) => r.observer === this && r.target === target);
		if (i >= 0) observers[i].options = o; else observers.push({ observer: this, target, options: o });
	}
	disconnect() {
		for (let i = observers.length - 1; i >= 0; i--) if (observers[i].observer === this) observers.splice(i, 1);
		this._records = [];
	}
	takeRecords() { const r = this._records; this._records = []; return r; }
}
G.MutationObserver = MutationObserver;
G.WebKitMutationObserver = MutationObserver;

class NodeList extends Array {
	item(i) { return this[i] ?? null; }
}
G.NodeList = NodeList;
G.HTMLCollection = NodeList;
const list = (ids) => {
	const out = new NodeList();
	for (const id of ids) out.push(wrap(id));
	return out;
};

class Node extends EventTarget {
	get nodeType() { return vn.type(this._id); }
	get nodeName() { return this.nodeType === 1 ? this.tagName : this.nodeType === 3 ? '#text' : this.nodeType === 8 ? '#comment' : this.nodeType === 9 ? '#document' : '#document-fragment'; }
	get ownerDocument() { return this.nodeType === 9 ? null : G.document; }
	get parentNode() { return wrap(vn.parent(this._id)); }
	get parentElement() { const p = vn.parent(this._id); return p && vn.type(p) === 1 ? wrap(p) : null; }
	get childNodes() { return list(vn.children(this._id)); }
	get firstChild() { return wrap(vn.first(this._id)); }
	get lastChild() { return wrap(vn.last(this._id)); }
	get nextSibling() { return wrap(vn.next(this._id)); }
	get previousSibling() { return wrap(vn.prev(this._id)); }
	get isConnected() { return vn.connected(this._id); }
	hasChildNodes() { return !!vn.first(this._id); }
	getRootNode() { let n = this; for (let p = n.parentNode; p; p = p.parentNode) n = p; return n; }
	contains(o) { return !!o && vn.contains(this._id, nodeOf(o)); }
	get textContent() { return this.nodeType === 9 ? null : vn.textGet(this._id); }
	set textContent(v) {
		const removed = this.nodeType === 1 || this.nodeType === 11 ? this.childNodes : [];
		vn.textSet(this._id, v == null ? '' : String(v));
		if (this.nodeType === 3 || this.nodeType === 8) queueRecord(this, { type: 'characterData' });
		else queueRecord(this, { type: 'childList', removedNodes: removed, addedNodes: this.childNodes });
	}
	get nodeValue() { const t = this.nodeType; return t === 3 || t === 8 ? vn.textGet(this._id) : null; }
	set nodeValue(v) { const t = this.nodeType; if (t === 3 || t === 8) this.textContent = v; }
	insertBefore(c, ref) {
		if (!(c instanceof Node)) throw new TypeError('insertBefore: not a Node');
		const added = c.nodeType === 11 ? c.childNodes : [c];
		const oldParent = c.nodeType !== 11 ? c.parentNode : null;
		if (oldParent) queueRecord(oldParent, { type: 'childList', removedNodes: [c] });
		if (!vn.insert(this._id, c._id, nodeOf(ref))) throw new Error('HierarchyRequestError: the node cannot be inserted here');
		queueRecord(this, { type: 'childList', addedNodes: added });
		for (const n of added) connectedHooks(n);
		return c;
	}
	appendChild(c) { return this.insertBefore(c, null); }
	removeChild(c) {
		if (!c || vn.parent(c._id) !== this._id) throw new Error('NotFoundError: not a child of this node');
		vn.detach(c._id);
		queueRecord(this, { type: 'childList', removedNodes: [c] });
		return c;
	}
	replaceChild(n, old) { this.insertBefore(n, old); return this.removeChild(old); }
	cloneNode(deep = false) { const w = wrap(vn.clone(this._id, deep)); if (this._cloneExtra) this._cloneExtra(w); return w; }
	isSameNode(o) { return o === this; }
	isEqualNode(o) { return !!o && o.nodeType === this.nodeType && (this.nodeType === 1 ? o.outerHTML === this.outerHTML : o.textContent === this.textContent); }
	compareDocumentPosition(o) {
		if (o === this) return 0;
		if (vn.contains(this._id, o._id)) return 20;
		if (vn.contains(o._id, this._id)) return 10;
		const all = G.document.querySelectorAll('*');
		const a = all.indexOf(this), b = all.indexOf(o);
		return a >= 0 && b >= 0 ? (a < b ? 4 : 2) : 1;
	}
	normalize() {}
	// ParentNode / ChildNode
	get children() { return list(vn.children(this._id).filter((i) => vn.type(i) === 1)); }
	get childElementCount() { return this.children.length; }
	get firstElementChild() { for (let c = vn.first(this._id); c; c = vn.next(c)) if (vn.type(c) === 1) return wrap(c); return null; }
	get lastElementChild() { for (let c = vn.last(this._id); c; c = vn.prev(c)) if (vn.type(c) === 1) return wrap(c); return null; }
	get nextElementSibling() { for (let c = vn.next(this._id); c; c = vn.next(c)) if (vn.type(c) === 1) return wrap(c); return null; }
	get previousElementSibling() { for (let c = vn.prev(this._id); c; c = vn.prev(c)) if (vn.type(c) === 1) return wrap(c); return null; }
	append(...ns) { for (const n of ns) this.appendChild(toNode(n)); }
	prepend(...ns) { const f = this.firstChild; for (const n of ns) this.insertBefore(toNode(n), f); }
	replaceChildren(...ns) {
		const removed = this.childNodes;
		for (const c of removed) vn.detach(c._id);
		if (removed.length) queueRecord(this, { type: 'childList', removedNodes: removed });
		this.append(...ns);
	}
	before(...ns) { const p = this.parentNode; if (p) for (const n of ns) p.insertBefore(toNode(n), this); }
	after(...ns) { const p = this.parentNode; if (!p) return; const nx = this.nextSibling; for (const n of ns) p.insertBefore(toNode(n), nx); }
	replaceWith(...ns) { const p = this.parentNode; if (!p) return; this.before(...ns); p.removeChild(this); }
	remove() { const p = this.parentNode; if (p) p.removeChild(this); }
	querySelector(sel) { const r = queryAllIds(this, sel, true); return r.length ? wrap(r[0]) : null; }
	querySelectorAll(sel) { return list(queryAllIds(this, sel, false)); }
	getElementsByClassName(c) { return this.querySelectorAll(String(c).trim().split(/\s+/).map((x) => '.' + cssEscape(x)).join('')); }
	getElementsByTagName(t) { return this.querySelectorAll(t === '*' ? '*' : String(t).toLowerCase()); }
	getElementsByTagNameNS(_, t) { return this.getElementsByTagName(t); }
}
Node.ELEMENT_NODE = 1; Node.ATTRIBUTE_NODE = 2; Node.TEXT_NODE = 3; Node.CDATA_SECTION_NODE = 4; Node.COMMENT_NODE = 8; Node.DOCUMENT_NODE = 9; Node.DOCUMENT_TYPE_NODE = 10; Node.DOCUMENT_FRAGMENT_NODE = 11;
Node.DOCUMENT_POSITION_DISCONNECTED = 1; Node.DOCUMENT_POSITION_PRECEDING = 2; Node.DOCUMENT_POSITION_FOLLOWING = 4; Node.DOCUMENT_POSITION_CONTAINS = 8; Node.DOCUMENT_POSITION_CONTAINED_BY = 16;
Object.assign(Node.prototype, { ELEMENT_NODE: 1, TEXT_NODE: 3, COMMENT_NODE: 8, DOCUMENT_NODE: 9, DOCUMENT_FRAGMENT_NODE: 11 });
G.Node = Node;

// lexbor's selector engine knows most CSS selectors, but does not implement :scope
const splitTopLevel = (s, sep) => {
	const out = [];
	let depthP = 0, depthB = 0, quote = '', start = 0;
	for (let i = 0; i < s.length; i++) {
		const ch = s[i];
		if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = ''; continue; }
		if (ch === '"' || ch === "'") { quote = ch; continue; }
		if (ch === '(') depthP++;
		else if (ch === ')') depthP = Math.max(0, depthP - 1);
		else if (ch === '[') depthB++;
		else if (ch === ']') depthB = Math.max(0, depthB - 1);
		else if (!depthP && !depthB && ch === sep) { out.push(s.slice(start, i)); start = i + 1; }
	}
	out.push(s.slice(start));
	return out;
};
const splitFirstCompound = (s) => {
	let depthP = 0, depthB = 0, quote = '';
	for (let i = 0; i < s.length; i++) {
		const ch = s[i];
		if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = ''; continue; }
		if (ch === '"' || ch === "'") { quote = ch; continue; }
		if (ch === '(') depthP++;
		else if (ch === ')') depthP = Math.max(0, depthP - 1);
		else if (ch === '[') depthB++;
		else if (ch === ']') depthB = Math.max(0, depthB - 1);
		else if (!depthP && !depthB && (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '>' || ch === '+' || ch === '~')) {
			return [s.slice(0, i), s.slice(i).trim()];
		}
	}
	return [s, ''];
};
const queryScopePart = (rootId, isDoc, part, one) => {
	part = part.trim();
	if (!part) return [];
	if (part[0] === '>') part = ':scope ' + part;
	if (!part.includes(':scope')) return vn.queryAll(isDoc ? 0 : rootId, part, one);
	if (!part.startsWith(':scope')) return vn.queryAll(isDoc ? 0 : rootId, part.replace(/:scope\b/g, '*'), one);
	const rest = part.slice(6).trim();
	if (!rest) return [];
	if (rest[0] === '>') {
		const after = rest.slice(1).trim();
		if (!after) return [];
		const [head, tail] = splitFirstCompound(after);
		const kids = vn.children(rootId);
		const out = [];
		for (const cid of kids) {
			if (vn.type(cid) !== 1) continue;
			if (head && !vn.matches(cid, head)) continue;
			if (!tail) {
				out.push(cid);
				if (one) return out;
			} else if (tail[0] === '>') {
				const sub = queryScopePart(cid, false, ':scope ' + tail, one);
				for (const id of sub) { out.push(id); if (one) return out; }
			} else {
				const sub = vn.queryAll(cid, tail, one);
				for (const id of sub) { out.push(id); if (one) return out; }
			}
		}
		return out;
	}
	return vn.queryAll(isDoc ? 0 : rootId, rest, one);
};
const queryAllIds = (node, sel, one) => {
	const s = String(sel).trim();
	const isDoc = node.nodeType === 9;
	if (!s.includes(':scope') && s[0] !== '>') return vn.queryAll(isDoc ? 0 : node._id, s, one);
	const parts = splitTopLevel(s, ',');
	if (parts.length === 1) return queryScopePart(node._id, isDoc, parts[0], one);
	const seen = new Set();
	const out = [];
	for (const p of parts) {
		for (const id of queryScopePart(node._id, isDoc, p, false)) {
			if (!seen.has(id)) {
				seen.add(id);
				out.push(id);
				if (one) return out;
			}
		}
	}
	return out;
};
const fixSel = (sel) => String(sel);
const cssEscape = (s) => String(s).replace(/[^a-zA-Z0-9_ -￿-]/g, (c) => '\\' + c).replace(/^(\d)/, '\\3$1 ');

class CharacterData extends Node {
	get data() { return vn.textGet(this._id); }
	set data(v) { this.textContent = v; }
	get length() { return this.data.length; }
	appendData(s) { this.data += s; }
	substringData(o, n) { return this.data.substr(o, n); }
	insertData(o, s) { const d = this.data; this.data = d.slice(0, o) + s + d.slice(o); }
	deleteData(o, n) { const d = this.data; this.data = d.slice(0, o) + d.slice(o + n); }
	replaceData(o, n, s) { const d = this.data; this.data = d.slice(0, o) + s + d.slice(o + n); }
}
class Text extends CharacterData {
	constructor(s = '') { super(); bind(this, vn.createText(String(s))); }
	get wholeText() { return this.data; }
	splitText(off) { const d = this.data; this.data = d.slice(0, off); const t = new Text(d.slice(off)); this.after(t); return t; }
}
class Comment extends CharacterData { constructor(s = '') { super(); bind(this, vn.createComment(String(s))); } }
class DocumentFragment extends Node {
	constructor() { super(); bind(this, vn.createFragment()); }
	getElementById(id) { return this.querySelector('#' + cssEscape(id)); }
}
Object.assign(G, { CharacterData, Text, Comment, DocumentFragment });
const bind = (w, id) => {
	Object.defineProperty(w, '_id', { value: id, enumerable: false });
	wrappers.set(id, w);
	return w;
};

class DOMTokenList {
	constructor(el, attr) { this._el = el; this._attr = attr; }
	_get() { const v = vn.getAttr(this._el._id, this._attr); return v ? v.split(/\s+/).filter(Boolean) : []; }
	_set(a) { this._el.setAttribute(this._attr, a.join(' ')); }
	get length() { return this._get().length; }
	get value() { return vn.getAttr(this._el._id, this._attr) || ''; }
	set value(v) { this._el.setAttribute(this._attr, v); }
	item(i) { return this._get()[i] ?? null; }
	contains(c) { return this._get().includes(String(c)); }
	add(...cs) { const a = this._get(); let ch = false; for (const c of cs) if (c && !a.includes(c)) { a.push(String(c)); ch = true; } if (ch || !vn.getAttr(this._el._id, this._attr) && a.length) this._set(a); }
	remove(...cs) { const a = this._get(); const b = a.filter((x) => !cs.includes(x)); if (b.length !== a.length) this._set(b); }
	toggle(c, force) {
		const has = this.contains(c);
		const on = force === undefined ? !has : !!force;
		if (on && !has) this.add(c); else if (!on && has) this.remove(c);
		return on;
	}
	replace(a, b) { const l = this._get(); const i = l.indexOf(a); if (i < 0) return false; l[i] = b; this._set([...new Set(l)]); return true; }
	supports() { return true; }
	forEach(fn, t) { this._get().forEach(fn, t); }
	entries() { return this._get().entries(); }
	keys() { return this._get().keys(); }
	values() { return this._get().values(); }
	[Symbol.iterator]() { return this._get()[Symbol.iterator](); }
	toString() { return this.value; }
}
G.DOMTokenList = DOMTokenList;

const styleMethods = {
	setProperty(el, p, v, prio) { vn.styleSet(el._id, p.startsWith('--') ? p : p.toLowerCase(), v == null ? '' : String(v) + (prio === 'important' ? ' !important' : '')); queueRecord(el, { type: 'attributes', attributeName: 'style' }); },
	getPropertyValue(el, p) { return vn.styleGet(el._id, p.startsWith('--') ? p : p.toLowerCase()); },
	removeProperty(el, p) { const o = vn.styleGet(el._id, p); vn.styleSet(el._id, p, ''); queueRecord(el, { type: 'attributes', attributeName: 'style' }); return o; },
	getPropertyPriority() { return ''; },
	item(el, i) { return styleNames(el)[i] || ''; },
};
const styleNames = (el) => (vn.getAttr(el._id, 'style') || '').split(';').map((d) => d.split(':')[0].trim()).filter(Boolean);
const makeStyle = (el) => new Proxy({}, {
	get(_, p) {
		if (p === Symbol.iterator) return () => styleNames(el)[Symbol.iterator]();
		if (typeof p === 'symbol') return undefined;
		if (/^\d+$/.test(p)) return styleNames(el)[Number(p)];
		if (p in styleMethods) return (...a) => styleMethods[p](el, ...a);
		if (p === 'cssText') return vn.getAttr(el._id, 'style') || '';
		if (p === 'length') return styleNames(el).length;
		if (p === 'cssFloat') return vn.styleGet(el._id, 'float');
		return vn.styleGet(el._id, kebab(p));
	},
	set(_, p, v) {
		if (typeof p === 'symbol') return true;
		if (p === 'cssText') { el.setAttribute('style', String(v)); return true; }
		vn.styleSet(el._id, p === 'cssFloat' ? 'float' : kebab(p), v == null ? '' : String(v));
		queueRecord(el, { type: 'attributes', attributeName: 'style' });
		return true;
	},
	has(_, p) { return typeof p === 'string'; },
});
const makeDataset = (el) => new Proxy({}, {
	get(_, p) { if (typeof p !== 'string') return undefined; const v = vn.getAttr(el._id, 'data-' + kebab(p)); return v == null ? undefined : v; },
	set(_, p, v) { el.setAttribute('data-' + kebab(p), String(v)); return true; },
	deleteProperty(_, p) { el.removeAttribute('data-' + kebab(p)); return true; },
	has(_, p) { return vn.getAttr(el._id, 'data-' + kebab(String(p))) != null; },
	ownKeys() { return el.getAttributeNames().filter((n) => n.startsWith('data-')).map((n) => camel(n.slice(5))); },
	getOwnPropertyDescriptor(_, p) { const v = vn.getAttr(el._id, 'data-' + kebab(String(p))); return v == null ? undefined : { value: v, enumerable: true, configurable: true, writable: true }; },
});

// ---- elements
class DOMRect {
	constructor(x = 0, y = 0, width = 0, height = 0) { this.x = x; this.y = y; this.width = width; this.height = height; }
	get left() { return Math.min(this.x, this.x + this.width); }
	get top() { return Math.min(this.y, this.y + this.height); }
	get right() { return Math.max(this.x, this.x + this.width); }
	get bottom() { return Math.max(this.y, this.y + this.height); }
	toJSON() { return { x: this.x, y: this.y, width: this.width, height: this.height, left: this.left, top: this.top, right: this.right, bottom: this.bottom }; }
	static fromRect(r = {}) { return new DOMRect(r.x, r.y, r.width, r.height); }
}
G.DOMRect = DOMRect;
G.DOMRectReadOnly = DOMRect;
let captureEl = null;
const attrRecord = (el, name, old) => queueRecord(el, { type: 'attributes', attributeName: name, oldValue: old });

class Element extends Node {
	get tagName() { const t = vn.tag(this._id); return vn.ns(this._id) === 1 ? t.toUpperCase() : t; }
	get localName() { return vn.tag(this._id); }
	get namespaceURI() { const n = vn.ns(this._id); return n === 2 ? 'http://www.w3.org/2000/svg' : 'http://www.w3.org/1999/xhtml'; }
	get prefix() { return null; }
	get id() { return vn.getAttr(this._id, 'id') || ''; }
	set id(v) { this.setAttribute('id', v); }
	get className() { return vn.getAttr(this._id, 'class') || ''; }
	set className(v) { this.setAttribute('class', v); }
	get classList() { return this._cl || (this._cl = new DOMTokenList(this, 'class')); }
	set classList(v) { this.setAttribute('class', v); }
	get style() { return this._st || (this._st = makeStyle(this)); }
	set style(v) { this.setAttribute('style', String(v)); }
	get dataset() { return this._ds || (this._ds = makeDataset(this)); }
	getAttribute(n) { return vn.getAttr(this._id, String(n).toLowerCase()); }
	getAttributeNS(_, n) { return this.getAttribute(n); }
	setAttribute(n, v) {
		n = String(n);
		if (vn.ns(this._id) === 1) n = n.toLowerCase();
		const old = observers.length ? vn.getAttr(this._id, n) : null;
		vn.setAttr(this._id, n, String(v));
		if (this._attrChanged) this._attrChanged(n);
		attrRecord(this, n, old);
	}
	setAttributeNS(_, n, v) { this.setAttribute(n.replace(/^xlink:/, 'xlink:'), v); }
	removeAttribute(n) {
		n = String(n).toLowerCase();
		if (vn.getAttr(this._id, n) == null) return;
		const old = observers.length ? vn.getAttr(this._id, n) : null;
		vn.rmAttr(this._id, n);
		if (this._attrChanged) this._attrChanged(n);
		attrRecord(this, n, old);
	}
	removeAttributeNS(_, n) { this.removeAttribute(n); }
	hasAttribute(n) { return vn.getAttr(this._id, String(n).toLowerCase()) != null; }
	hasAttributes() { return vn.attrs(this._id).length > 0; }
	toggleAttribute(n, force) { const has = this.hasAttribute(n); const on = force === undefined ? !has : !!force; if (on && !has) this.setAttribute(n, ''); else if (!on && has) this.removeAttribute(n); return on; }
	getAttributeNames() { const a = vn.attrs(this._id); const out = []; for (let i = 0; i < a.length; i += 2) out.push(a[i]); return out; }
	get attributes() {
		const a = vn.attrs(this._id);
		const out = [];
		for (let i = 0; i < a.length; i += 2) out.push({ name: a[i], localName: a[i], value: a[i + 1], nodeName: a[i], nodeValue: a[i + 1], specified: true });
		out.getNamedItem = (n) => out.find((x) => x.name === n) || null;
		out.item = (i) => out[i] || null;
		return out;
	}
	matches(sel) { return vn.matches(this._id, fixSel(sel)); }
	webkitMatchesSelector(sel) { return this.matches(sel); }
	closest(sel) { const s = fixSel(sel); for (let n = this._id; n; n = vn.parent(n)) if (vn.type(n) === 1 && vn.matches(n, s)) return wrap(n); return null; }
	get innerHTML() { return vn.htmlGet(this._id, false); }
	set innerHTML(v) {
		const removed = observers.length ? this.childNodes : [];
		vn.htmlSet(this._id, v == null ? '' : String(v));
		queueRecord(this, { type: 'childList', removedNodes: removed, addedNodes: observers.length ? this.childNodes : [] });
		for (const c of this.querySelectorAll('canvas,img')) connectedHooks(c);
	}
	get outerHTML() { return vn.htmlGet(this._id, true); }
	set outerHTML(v) { const p = this.parentNode; if (!p) return; const f = wrap(vn.parse(p._id, String(v))); p.insertBefore(f, this); p.removeChild(this); }
	insertAdjacentHTML(pos, html) {
		const ctx = /^(beforebegin|afterend)$/i.test(pos) ? this.parentNode : this;
		if (!ctx) return;
		this.insertAdjacentElement(pos, wrap(vn.parse(ctx._id, String(html))));
	}
	insertAdjacentText(pos, t) { this.insertAdjacentElement(pos, G.document.createTextNode(t)); }
	insertAdjacentElement(pos, el) {
		switch (String(pos).toLowerCase()) {
			case 'beforebegin': if (this.parentNode) this.parentNode.insertBefore(el, this); break;
			case 'afterbegin': this.insertBefore(el, this.firstChild); break;
			case 'beforeend': this.appendChild(el); break;
			case 'afterend': if (this.parentNode) this.parentNode.insertBefore(el, this.nextSibling); break;
		}
		return el;
	}
	get innerText() { return this.textContent; }
	set innerText(v) { this.textContent = v; }
	get outerText() { return this.textContent; }
	getBoundingClientRect() { const r = vn.rect(this._id); return new DOMRect(r[0], r[1], r[2], r[3]); }
	getClientRects() { const r = this.getBoundingClientRect(); return r.width || r.height ? [r] : []; }
	get offsetWidth() { return Math.round(vn.rect(this._id)[2]); }
	get offsetHeight() { return Math.round(vn.rect(this._id)[3]); }
	get offsetParent() { for (let p = this.parentElement; p; p = p.parentElement) { const pos = vn.computed(p._id, 'position'); if (pos && pos !== 'static') return p; if (p.tagName === 'BODY') return p; } return null; }
	get offsetLeft() { const r = vn.rect(this._id); const p = this.offsetParent; return Math.round(r[0] - (p ? vn.rect(p._id)[0] : 0)); }
	get offsetTop() { const r = vn.rect(this._id); const p = this.offsetParent; return Math.round(r[1] - (p ? vn.rect(p._id)[1] : 0)); }
	get clientWidth() { const s = vn.scroll(this._id); return Math.round(s[6] ? s[4] : (this === G.document.documentElement ? G.innerWidth : vn.rect(this._id)[2])); }
	get clientHeight() { const s = vn.scroll(this._id); return Math.round(s[6] ? s[5] : (this === G.document.documentElement ? G.innerHeight : vn.rect(this._id)[3])); }
	get clientLeft() { return 0; }
	get clientTop() { return 0; }
	get scrollWidth() { const s = vn.scroll(this._id); return Math.round(s[6] ? s[2] : vn.rect(this._id)[2]); }
	get scrollHeight() { const s = vn.scroll(this._id); return Math.round(s[6] ? s[3] : vn.rect(this._id)[3]); }
	get scrollTop() { return vn.scroll(this._id)[1]; }
	set scrollTop(v) { const s = vn.scroll(this._id); vn.setScroll(this._id, s[0], Number(v) || 0); const n = vn.scroll(this._id); if (n[0] !== s[0] || n[1] !== s[1]) fire(this, new Event('scroll', { bubbles: false })); }
	get scrollLeft() { return vn.scroll(this._id)[0]; }
	set scrollLeft(v) { const s = vn.scroll(this._id); vn.setScroll(this._id, Number(v) || 0, s[1]); const n = vn.scroll(this._id); if (n[0] !== s[0] || n[1] !== s[1]) fire(this, new Event('scroll', { bubbles: false })); }
	scrollTo(x, y) { const s = vn.scroll(this._id); if (typeof x === 'object' && x) { y = x.top ?? s[1]; x = x.left ?? s[0]; } vn.setScroll(this._id, Number(x) || 0, Number(y) || 0); const n = vn.scroll(this._id); if (n[0] !== s[0] || n[1] !== s[1]) fire(this, new Event('scroll', { bubbles: false })); }
	scroll(x, y) { this.scrollTo(x, y); }
	scrollBy(x, y) { if (typeof x === 'object' && x) { y = x.top || 0; x = x.left || 0; } this.scrollTo(this.scrollLeft + (Number(x) || 0), this.scrollTop + (Number(y) || 0)); }
	scrollIntoView() {
		const r = this.getBoundingClientRect();
		for (let p = this.parentElement; p; p = p.parentElement) {
			const s = vn.scroll(p._id);
			if (!s[6] || s[3] <= s[5] + 0.5) continue;
			const pr = p.getBoundingClientRect();
			if (r.top < pr.top) p.scrollTop = s[1] - (pr.top - r.top);
			else if (r.bottom > pr.top + s[5]) p.scrollTop = s[1] + (r.bottom - pr.top - s[5]);
			break;
		}
	}
	scrollIntoViewIfNeeded() { this.scrollIntoView(); }
	setPointerCapture() { captureEl = this; }
	releasePointerCapture() { if (captureEl === this) captureEl = null; }
	hasPointerCapture() { return captureEl === this; }
	requestPointerLock() { pendingLock = this; vn.emit('pointerlock', 'true'); return Promise.resolve(); }
	requestFullscreen() { pendingFull = this; vn.emit('fullscreen', 'true'); return Promise.resolve(); }
	webkitRequestFullscreen() { return this.requestFullscreen(); }
	animate(_k, opts) {
		const dur = typeof opts === 'number' ? opts : (opts && opts.duration) || 0;
		const a = { playState: 'running', onfinish: null, oncancel: null, currentTime: 0, effect: null, cancel() { this.playState = 'idle'; }, finish() {}, play() {}, pause() {}, reverse() {}, addEventListener() {}, removeEventListener() {}, commitStyles() {}, persist() {} };
		a.finished = new Promise((res) => setTimeout(() => { a.playState = 'finished'; if (a.onfinish) a.onfinish({}); res(a); }, dur));
		return a;
	}
	getAnimations() { return []; }
	attachShadow() { return this; }
	get shadowRoot() { return null; }
	get slot() { return ''; }
	get assignedSlot() { return null; }
	focus() { vn.focus(this._id); }
	blur() { vn.blur(this._id); }
	click() { synthClick(this); }
}
G.Element = Element;

const reflect = (proto, props) => {
	for (const [p, attr, kind] of props) {
		Object.defineProperty(proto, p, {
			get() {
				const v = vn.getAttr(this._id, attr);
				if (kind === 'bool') return v != null;
				if (kind === 'num') return v == null || v === '' ? (p === 'tabIndex' ? (/^(a|button|input|select|textarea)$/i.test(this.tagName) ? 0 : -1) : 0) : Number(v);
				return v ?? '';
			},
			set(v) {
				if (kind === 'bool') this.toggleAttribute(attr, !!v);
				else this.setAttribute(attr, String(v));
			},
			configurable: true,
		});
	}
};
class HTMLElement extends Element {
	get hidden() { return this.hasAttribute('hidden'); }
	set hidden(v) { this.toggleAttribute('hidden', !!v); }
	get isContentEditable() { return false; }
	get contentEditable() { return vn.getAttr(this._id, 'contenteditable') || 'inherit'; }
	set contentEditable(v) { this.setAttribute('contenteditable', v); }
	get inert() { return this.hasAttribute('inert'); }
	set inert(v) { this.toggleAttribute('inert', !!v); }
	get offsetLeft() { return super.offsetLeft; }
}
reflect(HTMLElement.prototype, [['title', 'title'], ['lang', 'lang'], ['dir', 'dir'], ['tabIndex', 'tabindex', 'num'], ['draggable', 'draggable', 'bool'], ['accessKey', 'accesskey'], ['translate', 'translate'], ['spellcheck', 'spellcheck', 'bool'], ['autofocus', 'autofocus', 'bool']]);
G.HTMLElement = HTMLElement;
class SVGElement extends Element {
	get ownerSVGElement() { return this.closest('svg'); }
	getBBox() { const r = this.getBoundingClientRect(); return { x: 0, y: 0, width: r.width, height: r.height }; }
	get className() { const v = vn.getAttr(this._id, 'class') || ''; return { baseVal: v, animVal: v, toString: () => v }; }
	set className(v) { this.setAttribute('class', v); }
}
G.SVGElement = SVGElement;
G.SVGSVGElement = class SVGSVGElement extends SVGElement {};
G.SVGGraphicsElement = SVGElement;

// ---- form controls
const formReflect = [['name', 'name'], ['disabled', 'disabled', 'bool'], ['required', 'required', 'bool'], ['readOnly', 'readonly', 'bool'], ['autocomplete', 'autocomplete']];
class HTMLInputElement extends HTMLElement {
	get type() { return (vn.getAttr(this._id, 'type') || 'text').toLowerCase(); }
	set type(v) { this.setAttribute('type', v); }
	get value() { return vn.value(this._id); }
	set value(v) { vn.setValue(this._id, v == null ? '' : String(v)); }
	get valueAsNumber() { const n = parseFloat(this.value); return isNaN(n) ? NaN : n; }
	set valueAsNumber(v) { this.value = String(v); }
	get checked() { return vn.checked(this._id); }
	set checked(v) {
		vn.setChecked(this._id, !!v);
		// a radio group keeps one checked
		if (v && this.type === 'radio' && this.name) {
			const root = this.form || G.document;
			for (const r of root.querySelectorAll('input[type="radio"]')) if (r !== this && r.name === this.name) vn.setChecked(r._id, false);
		}
	}
	get defaultChecked() { return this.hasAttribute('checked'); }
	set defaultChecked(v) { this.toggleAttribute('checked', !!v); }
	get defaultValue() { return vn.getAttr(this._id, 'value') || ''; }
	set defaultValue(v) { this.setAttribute('value', v); }
	get indeterminate() { return !!this._ind; }
	set indeterminate(v) { this._ind = !!v; }
	get form() { return this.closest('form'); }
	get files() { return []; }
	get labels() { return this.id ? G.document.querySelectorAll('label[for="' + this.id + '"]') : []; }
	get selectionStart() { return vn.selection(this._id)[0]; }
	set selectionStart(v) { this.setSelectionRange(v, Math.max(v, this.selectionEnd)); }
	get selectionEnd() { return vn.selection(this._id)[1]; }
	set selectionEnd(v) { this.setSelectionRange(this.selectionStart, v); }
	get selectionDirection() { return 'forward'; }
	setSelectionRange(s, e) { vn.setSelection(this._id, s, e); }
	select() { vn.setSelection(this._id, 0, 1 << 30); }
	setRangeText(t, s = this.selectionStart, e = this.selectionEnd) { const v = this.value; this.value = v.slice(0, s) + t + v.slice(e); }
	checkValidity() { return true; }
	reportValidity() { return true; }
	setCustomValidity() {}
	get validity() { return { valid: true }; }
	get validationMessage() { return ''; }
	showPicker() {}
	stepUp(n = 1) { this.value = String((parseFloat(this.value) || 0) + n * (parseFloat(this.step) || 1)); }
	stepDown(n = 1) { this.stepUp(-n); }
}
reflect(HTMLInputElement.prototype, [...formReflect, ['placeholder', 'placeholder'], ['min', 'min'], ['max', 'max'], ['step', 'step'], ['maxLength', 'maxlength', 'num'], ['size', 'size', 'num'], ['multiple', 'multiple', 'bool'], ['accept', 'accept'], ['pattern', 'pattern'], ['list', 'list'], ['inputMode', 'inputmode']]);
class HTMLTextAreaElement extends HTMLInputElement {
	get type() { return 'textarea'; }
	get defaultValue() { return this.textContent; }
	set defaultValue(v) { this.textContent = v; }
}
reflect(HTMLTextAreaElement.prototype, [['rows', 'rows', 'num'], ['cols', 'cols', 'num'], ['wrap', 'wrap']]);
class HTMLOptionElement extends HTMLElement {
	get value() { const v = vn.getAttr(this._id, 'value'); return v == null ? this.textContent.trim() : v; }
	set value(v) { this.setAttribute('value', v); }
	get text() { return this.textContent; }
	set text(v) { this.textContent = v; }
	get label() { return vn.getAttr(this._id, 'label') ?? this.text; }
	get selected() { const s = this.closest('select'); return s ? s.selectedIndex >= 0 && s.options[s.selectedIndex] === this : this.hasAttribute('selected'); }
	set selected(v) {
		const s = this.closest('select');
		if (s && v) for (const o of s.options) if (o !== this) o.removeAttribute('selected');
		this.toggleAttribute('selected', !!v);
		if (s) vn.setValue(s._id, this.value);
	}
	get defaultSelected() { return this.hasAttribute('selected'); }
	set defaultSelected(v) { this.toggleAttribute('selected', !!v); }
	get index() { const s = this.closest('select'); return s ? s.options.indexOf(this) : 0; }
	get form() { return this.closest('form'); }
}
reflect(HTMLOptionElement.prototype, [['disabled', 'disabled', 'bool']]);
class HTMLSelectElement extends HTMLElement {
	get type() { return this.multiple ? 'select-multiple' : 'select-one'; }
	get options() { const o = this.querySelectorAll('option'); o.add = (opt, before) => this.add(opt, before); o.remove = (i) => this.remove(i); Object.defineProperty(o, 'selectedIndex', { get: () => this.selectedIndex, set: (v) => { this.selectedIndex = v; } }); return o; }
	get length() { return this.querySelectorAll('option').length; }
	set length(n) { const o = this.querySelectorAll('option'); for (let i = n; i < o.length; i++) o[i].remove(); }
	get selectedOptions() { const i = this.selectedIndex; return i >= 0 ? [this.options[i]] : []; }
	get value() { const v = vn.value(this._id); if (v !== '' || !this.length) return v; const i = this.selectedIndex; return i >= 0 ? this.options[i].value : ''; }
	set value(v) {
		const opts = this.querySelectorAll('option');
		let found = false;
		for (const o of opts) { const on = !found && o.value === String(v); if (on) found = true; o.toggleAttribute('selected', on); }
		vn.setValue(this._id, found ? String(v) : '');
	}
	get selectedIndex() {
		const opts = this.querySelectorAll('option');
		if (!opts.length) return -1;
		const v = vn.value(this._id);
		let i = v !== '' ? opts.findIndex((o) => o.value === v) : -1;
		if (i < 0) i = opts.findIndex((o) => o.hasAttribute('selected'));
		return i < 0 && !this.multiple ? 0 : i;
	}
	set selectedIndex(i) { const o = this.querySelectorAll('option')[i]; if (o) this.value = o.value; else vn.setValue(this._id, ''); }
	add(opt, before) { if (typeof before === 'number') before = this.options[before]; this.insertBefore(opt, before || null); }
	remove(i) { if (i === undefined) return super.remove(); const o = this.options[i]; if (o) o.remove(); }
	item(i) { return this.options[i] || null; }
	namedItem(n) { return this.querySelector('option[name="' + n + '"],option#' + cssEscape(n)); }
	get form() { return this.closest('form'); }
	checkValidity() { return true; }
	showPicker() {}
}
reflect(HTMLSelectElement.prototype, [...formReflect, ['multiple', 'multiple', 'bool'], ['size', 'size', 'num']]);
class HTMLButtonElement extends HTMLElement {
	get type() { return (vn.getAttr(this._id, 'type') || 'submit').toLowerCase(); }
	set type(v) { this.setAttribute('type', v); }
	get value() { return vn.getAttr(this._id, 'value') || ''; }
	set value(v) { this.setAttribute('value', v); }
	get form() { return this.closest('form'); }
}
reflect(HTMLButtonElement.prototype, formReflect);
class HTMLFormElement extends HTMLElement {
	get elements() { return this.querySelectorAll('input,select,textarea,button'); }
	get length() { return this.elements.length; }
	submit() {}
	requestSubmit() { dispatch(this, new Event('submit', { bubbles: true, cancelable: true })); }
	reset() { for (const e of this.elements) if (e.defaultValue !== undefined && e.tagName !== 'BUTTON') e.value = e.defaultValue; }
	checkValidity() { return true; }
	reportValidity() { return true; }
}
reflect(HTMLFormElement.prototype, [['action', 'action'], ['method', 'method'], ['name', 'name']]);
class HTMLLabelElement extends HTMLElement {
	get htmlFor() { return vn.getAttr(this._id, 'for') || ''; }
	set htmlFor(v) { this.setAttribute('for', v); }
	get control() { const f = this.htmlFor; return f ? G.document.getElementById(f) : this.querySelector('input,select,textarea,button'); }
}
class HTMLAnchorElement extends HTMLElement {
	get href() { const h = vn.getAttr(this._id, 'href'); return h == null ? '' : new URL(h, G.location.href).href; }
	set href(v) { this.setAttribute('href', v); }
	toString() { return this.href; }
}
reflect(HTMLAnchorElement.prototype, [['target', 'target'], ['download', 'download'], ['rel', 'rel']]);
class HTMLDetailsElement extends HTMLElement {
	get open() { return this.hasAttribute('open'); }
	set open(v) { const was = this.open; this.toggleAttribute('open', !!v); if (was !== !!v) setTimeout(() => dispatch(this, new Event('toggle')), 0); }
}
class HTMLDialogElement extends HTMLElement {
	get open() { return this.hasAttribute('open'); }
	set open(v) { this.toggleAttribute('open', !!v); }
	show() { this.open = true; }
	showModal() { this.open = true; }
	close(rv) { if (rv !== undefined) this.returnValue = rv; this.open = false; dispatch(this, new Event('close')); }
}
class HTMLTemplateElement extends HTMLElement {
	get content() { return this._content || (this._content = new DocumentFragment()); }
	get innerHTML() { return this.content.childNodes.map((n) => (n.nodeType === 1 ? n.outerHTML : n.textContent)).join(''); }
	set innerHTML(v) { this._content = wrap(vn.parse(G.document.body._id, String(v))); }
}
class HTMLIFrameElement extends HTMLElement {
	get contentWindow() { return null; }
	get contentDocument() { return null; }
}
reflect(HTMLIFrameElement.prototype, [['src', 'src'], ['allow', 'allow'], ['sandbox', 'sandbox']]);
class HTMLStyleElement extends HTMLElement {
	get sheet() { return { cssRules: [], insertRule: (r) => { this.textContent += '\n' + r; return 0; }, deleteRule() {} }; }
}
class HTMLLinkElement extends HTMLElement {}
reflect(HTMLLinkElement.prototype, [['rel', 'rel'], ['href', 'href'], ['type', 'type']]);
class HTMLScriptElement extends HTMLElement {}
reflect(HTMLScriptElement.prototype, [['src', 'src'], ['type', 'type']]);
class HTMLMediaElement extends HTMLElement {
	play() { return Promise.resolve(); }
	pause() {}
	load() {}
	canPlayType() { return ''; }
	get paused() { return true; }
}
reflect(HTMLMediaElement.prototype, [['src', 'src'], ['loop', 'loop', 'bool'], ['muted', 'muted', 'bool'], ['autoplay', 'autoplay', 'bool']]);
Object.assign(G, { HTMLInputElement, HTMLTextAreaElement, HTMLOptionElement, HTMLSelectElement, HTMLButtonElement, HTMLFormElement, HTMLLabelElement, HTMLAnchorElement, HTMLDetailsElement, HTMLDialogElement, HTMLTemplateElement, HTMLIFrameElement, HTMLStyleElement, HTMLLinkElement, HTMLScriptElement, HTMLMediaElement, HTMLVideoElement: HTMLMediaElement, HTMLAudioElement: HTMLMediaElement });
const simple = ['Div', 'Span', 'Paragraph', 'Heading', 'UList', 'OList', 'LI', 'Table', 'TableRow', 'TableCell', 'TableSection', 'Pre', 'HR', 'BR', 'Body', 'Head', 'Html', 'FieldSet', 'Legend', 'Meta', 'Title', 'DataList', 'Progress', 'Meter', 'Output', 'Menu', 'Picture', 'Source', 'Slot', 'Unknown', 'Quote', 'Mod', 'TableCaption', 'TableCol', 'DList', 'Base', 'Map', 'Area', 'Embed', 'Object', 'Param', 'Time', 'Data', 'Track', 'OptGroup'];
for (const n of simple) G['HTML' + n + 'Element'] = class extends HTMLElement {};
G.HTMLOptGroupElement = class HTMLOptGroupElement extends HTMLElement {};
reflect(G.HTMLTableCellElement.prototype, [['colSpan', 'colspan', 'num'], ['rowSpan', 'rowspan', 'num']]);
reflect(G.HTMLProgressElement.prototype, [['value', 'value', 'num'], ['max', 'max', 'num']]);
reflect(G.HTMLMeterElement.prototype, [['value', 'value', 'num'], ['min', 'min', 'num'], ['max', 'max', 'num']]);
reflect(G.HTMLFieldSetElement.prototype, [['disabled', 'disabled', 'bool']]);
G.HTMLTableElement.prototype.insertRow = function (i = -1) { const tb = this.tBodies[0] || this.appendChild(G.document.createElement('tbody')); return tb.insertRow(i); };
Object.defineProperty(G.HTMLTableElement.prototype, 'tBodies', { get() { return this.querySelectorAll(':scope > tbody'); } });
Object.defineProperty(G.HTMLTableElement.prototype, 'rows', { get() { return this.querySelectorAll('tr'); } });
G.HTMLTableSectionElement.prototype.insertRow = function (i = -1) { const r = G.document.createElement('tr'); const rows = this.querySelectorAll(':scope > tr'); this.insertBefore(r, i < 0 || i >= rows.length ? null : rows[i]); return r; };
Object.defineProperty(G.HTMLTableSectionElement.prototype, 'rows', { get() { return this.querySelectorAll(':scope > tr'); } });
G.HTMLTableRowElement.prototype.insertCell = function (i = -1) { const c = G.document.createElement('td'); const cells = this.cells; this.insertBefore(c, i < 0 || i >= cells.length ? null : cells[i]); return c; };
Object.defineProperty(G.HTMLTableRowElement.prototype, 'cells', { get() { return this.querySelectorAll(':scope > td, :scope > th'); } });

const TAGS = {
	div: G.HTMLDivElement, span: G.HTMLSpanElement, p: G.HTMLParagraphElement, h1: G.HTMLHeadingElement, h2: G.HTMLHeadingElement, h3: G.HTMLHeadingElement, h4: G.HTMLHeadingElement, h5: G.HTMLHeadingElement, h6: G.HTMLHeadingElement,
	ul: G.HTMLUListElement, ol: G.HTMLOListElement, li: G.HTMLLIElement, table: G.HTMLTableElement, tr: G.HTMLTableRowElement, td: G.HTMLTableCellElement, th: G.HTMLTableCellElement, thead: G.HTMLTableSectionElement, tbody: G.HTMLTableSectionElement, tfoot: G.HTMLTableSectionElement,
	pre: G.HTMLPreElement, hr: G.HTMLHRElement, br: G.HTMLBRElement, body: G.HTMLBodyElement, head: G.HTMLHeadElement, html: G.HTMLHtmlElement, fieldset: G.HTMLFieldSetElement, legend: G.HTMLLegendElement, meta: G.HTMLMetaElement, title: G.HTMLTitleElement,
	datalist: G.HTMLDataListElement, progress: G.HTMLProgressElement, meter: G.HTMLMeterElement, output: G.HTMLOutputElement, menu: G.HTMLMenuElement, optgroup: G.HTMLOptGroupElement,
	input: HTMLInputElement, textarea: HTMLTextAreaElement, option: HTMLOptionElement, select: HTMLSelectElement, button: HTMLButtonElement, form: HTMLFormElement, label: HTMLLabelElement, a: HTMLAnchorElement,
	details: HTMLDetailsElement, dialog: HTMLDialogElement, template: HTMLTemplateElement, iframe: HTMLIFrameElement, style: HTMLStyleElement, link: HTMLLinkElement, script: HTMLScriptElement, video: HTMLMediaElement, audio: HTMLMediaElement,
};
// canvas and img are defined with the canvas and image code below (TAGS filled in there)

function wrap(id) {
	if (!id) return null;
	let w = wrappers.get(id);
	if (w) return w;
	const t = vn.type(id);
	let cls;
	if (t === 1) cls = vn.ns(id) === 2 ? (vn.tag(id) === 'svg' ? G.SVGSVGElement : SVGElement) : TAGS[vn.tag(id)] || HTMLElement;
	else if (t === 3 || t === 4) cls = Text;
	else if (t === 8) cls = Comment;
	else if (t === 9) cls = Document;
	else if (t === 11) cls = DocumentFragment;
	else cls = Node;
	w = Object.create(cls.prototype);
	return bind(w, id);
}

// elements that need setup when they enter the document (canvas bitmaps, image loads)
function connectedHooks(n) {
	if (!n || n.nodeType !== 1) return;
	if (n._connected) n._connected();
	if (n.firstElementChild) for (const c of n.querySelectorAll('canvas,img')) if (c._connected) c._connected();
}

// ---- canvas 2D
const canvasSize = (c) => [Number(vn.getAttr(c._id, 'width') ?? 300) || 0, Number(vn.getAttr(c._id, 'height') ?? 150) || 0];
const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const ap = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
class CanvasGradient {
	constructor(kind = 0, coords = [0, 0, 1, 0]) { this._kind = kind; this._coords = coords.map(Number); this.stops = []; }
	addColorStop(o, c) { this.stops.push([Number(o), String(c)]); }
	_pack() {
		const out = [this._kind, ...this._coords];
		for (const [o, c] of this.stops) out.push(o, c);
		return out;
	}
}
class CanvasPattern { setTransform() {} }
class ImageData {
	constructor(a, b, c) {
		if (a instanceof Uint8ClampedArray) { this.data = a; this.width = b; this.height = c ?? a.length / 4 / b; }
		else { this.width = a; this.height = b; this.data = new Uint8ClampedArray(a * b * 4); }
		this.colorSpace = 'srgb';
	}
}
class Path2D {
	constructor(p) { this._c = p instanceof Path2D ? p._c.slice() : []; this._sx = 0; this._sy = 0; this._cx = 0; this._cy = 0; }
	_pt(op, x, y) { this._c.push(op, x, y); this._cx = x; this._cy = y; }
	moveTo(x, y) { this._pt(0, x, y); this._sx = x; this._sy = y; }
	lineTo(x, y) { if (!this._c.length) this.moveTo(x, y); else this._pt(1, x, y); }
	closePath() { this._c.push(2); this._cx = this._sx; this._cy = this._sy; }
	rect(x, y, w, h) { this.moveTo(x, y); this.lineTo(x + w, y); this.lineTo(x + w, y + h); this.lineTo(x, y + h); this.closePath(); }
	roundRect(x, y, w, h, r = 0) {
		const rr = Math.min(Array.isArray(r) ? (typeof r[0] === 'object' ? r[0].x : r[0]) || 0 : typeof r === 'object' ? r.x : r, Math.abs(w) / 2, Math.abs(h) / 2);
		if (!rr) return this.rect(x, y, w, h);
		this.moveTo(x + rr, y); this.arcTo(x + w, y, x + w, y + h, rr); this.arcTo(x + w, y + h, x, y + h, rr); this.arcTo(x, y + h, x, y, rr); this.arcTo(x, y, x + w, y, rr); this.closePath();
	}
	arc(x, y, r, a0, a1, ccw = false) {
		let d = a1 - a0;
		if (!ccw && d < 0) d = (d % (2 * Math.PI)) + 2 * Math.PI;
		if (ccw && d > 0) d = (d % (2 * Math.PI)) - 2 * Math.PI;
		if (Math.abs(a1 - a0) >= 2 * Math.PI) d = ccw ? -2 * Math.PI : 2 * Math.PI;
		const n = Math.max(4, Math.ceil(Math.abs(d) * Math.max(r, 1) / 2));
		for (let i = 0; i <= n; i++) {
			const a = a0 + (d * i) / n;
			const px = x + Math.cos(a) * r, py = y + Math.sin(a) * r;
			if (i === 0) this._c.length ? this.lineTo(px, py) : this.moveTo(px, py); else this.lineTo(px, py);
		}
	}
	ellipse(x, y, rx, ry, rot, a0, a1, ccw) {
		const p = new Path2D(); p.arc(0, 0, 1, a0, a1, ccw);
		const c = Math.cos(rot || 0), s = Math.sin(rot || 0);
		for (let i = 0; i < p._c.length;) {
			const op = p._c[i];
			if (op === 2) { i++; continue; }
			const ux = p._c[i + 1] * rx, uy = p._c[i + 2] * ry;
			const px = x + ux * c - uy * s, py = y + ux * s + uy * c;
			if (op === 0 && !this._c.length) this.moveTo(px, py); else this.lineTo(px, py);
			i += 3;
		}
	}
	arcTo(x1, y1, x2, y2, r) {
		const x0 = this._cx, y0 = this._cy;
		const a1 = Math.atan2(y0 - y1, x0 - x1), a2 = Math.atan2(y2 - y1, x2 - x1);
		let t = a2 - a1;
		while (t > Math.PI) t -= 2 * Math.PI;
		while (t < -Math.PI) t += 2 * Math.PI;
		const half = Math.abs(t) / 2;
		if (!r || half < 1e-6 || Math.abs(half - Math.PI / 2) < 1e-9 && false) return this.lineTo(x1, y1);
		const dist = r / Math.tan(half);
		const tx0 = x1 + Math.cos(a1) * dist, ty0 = y1 + Math.sin(a1) * dist;
		const tx1 = x1 + Math.cos(a2) * dist, ty1 = y1 + Math.sin(a2) * dist;
		const bis = a1 + t / 2;
		const cd = r / Math.sin(half);
		const cx = x1 + Math.cos(bis) * cd, cy = y1 + Math.sin(bis) * cd;
		this.lineTo(tx0, ty0);
		const s0 = Math.atan2(ty0 - cy, tx0 - cx), s1 = Math.atan2(ty1 - cy, tx1 - cx);
		this.arc(cx, cy, r, s0, s1, t > 0);
	}
	quadraticCurveTo(cx, cy, x, y) {
		const x0 = this._cx, y0 = this._cy;
		for (let i = 1; i <= 12; i++) { const t = i / 12, u = 1 - t; this.lineTo(u * u * x0 + 2 * u * t * cx + t * t * x, u * u * y0 + 2 * u * t * cy + t * t * y); }
	}
	bezierCurveTo(c1x, c1y, c2x, c2y, x, y) {
		const x0 = this._cx, y0 = this._cy;
		for (let i = 1; i <= 16; i++) { const t = i / 16, u = 1 - t; this.lineTo(u * u * u * x0 + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * x, u * u * u * y0 + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * y); }
	}
	addPath(p) { this._c.push(...p._c); }
}
const paintOf = (s) => (s instanceof CanvasGradient ? s._pack() : typeof s === 'string' ? s : '#000');
class CanvasRenderingContext2D {
	constructor(canvas) {
		this.canvas = canvas;
		this._s = { fillStyle: '#000000', strokeStyle: '#000000', lineWidth: 1, font: '10px sans-serif', textAlign: 'start', textBaseline: 'alphabetic', globalAlpha: 1, globalCompositeOperation: 'source-over', imageSmoothingEnabled: true, imageSmoothingQuality: 'low', lineCap: 'butt', lineJoin: 'miter', miterLimit: 10, shadowBlur: 0, shadowColor: 'rgba(0, 0, 0, 0)', shadowOffsetX: 0, shadowOffsetY: 0, direction: 'ltr', letterSpacing: '0px', filter: 'none', m: [1, 0, 0, 1, 0, 0], dash: [], lineDashOffset: 0 };
		this._stack = [];
		this._path = new Path2D();
	}
	get _id() { return this.canvas._id; }
	save() { this._stack.push(Object.assign({}, this._s, { m: this._s.m.slice(), dash: this._s.dash.slice() })); vn.cvSave(this._id); }
	restore() { if (this._stack.length) { this._s = this._stack.pop(); vn.cvRestore(this._id); } }
	reset() { this._stack = []; vn.cvResetClip(this._id); this.canvas.width = this.canvas.width; }
	setTransform(a, b, c, d, e, f) { if (typeof a === 'object' && a) { this._s.m = [a.a ?? a.m11 ?? 1, a.b ?? 0, a.c ?? 0, a.d ?? 1, a.e ?? 0, a.f ?? 0]; } else this._s.m = [a, b, c, d, e, f].map(Number); }
	resetTransform() { this._s.m = [1, 0, 0, 1, 0, 0]; }
	getTransform() { const [a, b, c, d, e, f] = this._s.m; return { a, b, c, d, e, f, m11: a, m12: b, m21: c, m22: d, m41: e, m42: f, is2D: true, isIdentity: a === 1 && !b && !c && d === 1 && !e && !f }; }
	transform(a, b, c, d, e, f) { this._s.m = mul(this._s.m, [a, b, c, d, e, f]); }
	translate(x, y) { this.transform(1, 0, 0, 1, x, y); }
	scale(x, y) { this.transform(x, 0, 0, y, 0, 0); }
	rotate(a) { const c = Math.cos(a), s = Math.sin(a); this.transform(c, s, -s, c, 0, 0); }
	fillRect(x, y, w, h) { vn.cvFillRect(this._id, x, y, w, h, paintOf(this._s.fillStyle), this._s.m, this._s.globalAlpha, this._s.globalCompositeOperation); }
	clearRect(x, y, w, h) { vn.cvClearRect(this._id, x, y, w, h, this._s.m); }
	strokeRect(x, y, w, h) { const p = new Path2D(); p.rect(x, y, w, h); this.stroke(p); }
	beginPath() { this._path = new Path2D(); }
	closePath() { this._path.closePath(); }
	moveTo(x, y) { this._path.moveTo(x, y); }
	lineTo(x, y) { this._path.lineTo(x, y); }
	rect(x, y, w, h) { this._path.rect(x, y, w, h); }
	roundRect(x, y, w, h, r) { this._path.roundRect(x, y, w, h, r); }
	arc(...a) { this._path.arc(...a); }
	arcTo(...a) { this._path.arcTo(...a); }
	ellipse(...a) { this._path.ellipse(...a); }
	quadraticCurveTo(...a) { this._path.quadraticCurveTo(...a); }
	bezierCurveTo(...a) { this._path.bezierCurveTo(...a); }
	_dev(p) {
		const m = this._s.m, c = p._c, out = new Float64Array(c.length);
		for (let i = 0; i < c.length;) {
			if (c[i] === 2) { out[i] = 2; i++; continue; }
			const [x, y] = ap(m, c[i + 1], c[i + 2]);
			out[i] = c[i]; out[i + 1] = x; out[i + 2] = y; i += 3;
		}
		return out;
	}
	fill(a, b) {
		const p = a instanceof Path2D ? a : this._path;
		const rule = typeof a === 'string' ? a : b;
		vn.cvPath(this._id, this._dev(p), paintOf(this._s.fillStyle), true, rule === 'evenodd', 0, this._s.globalAlpha, this._s.globalCompositeOperation, this._s.m, this._s.lineCap, this._s.lineJoin, this._s.miterLimit, this._s.dash, this._s.lineDashOffset);
	}
	stroke(a) {
		const p = a instanceof Path2D ? a : this._path;
		const m = this._s.m;
		const scale = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
		const lw = this._s.lineWidth * scale;
		const dash = this._s.dash.length ? this._s.dash.map((v) => v * scale) : this._s.dash;
		vn.cvPath(this._id, this._dev(p), paintOf(this._s.strokeStyle), false, false, lw, this._s.globalAlpha, this._s.globalCompositeOperation, this._s.m, this._s.lineCap, this._s.lineJoin, this._s.miterLimit, dash, this._s.lineDashOffset * scale);
	}
	clip(a, b) {
		const p = a instanceof Path2D ? a : this._path;
		const rule = typeof a === 'string' ? a : b;
		vn.cvClip(this._id, this._dev(p), rule === 'evenodd');
	}
	isPointInPath() { return false; }
	isPointInStroke() { return false; }
	setLineDash(d) { this._s.dash = Array.isArray(d) ? d.map(Number).filter((x) => Number.isFinite(x) && x >= 0) : []; }
	getLineDash() { return this._s.dash.slice(); }
	fillText(t, x, y) { vn.cvText(this._id, String(t), x, y, this._s.font, paintOf(this._s.fillStyle), this._align(), this._s.textBaseline, this._s.m, this._s.globalAlpha, this._s.globalCompositeOperation); }
	strokeText(t, x, y) { vn.cvText(this._id, String(t), x, y, this._s.font, paintOf(this._s.strokeStyle), this._align(), this._s.textBaseline, this._s.m, this._s.globalAlpha, this._s.globalCompositeOperation); }
	_align() { const a = this._s.textAlign; return a === 'start' ? 'left' : a === 'end' ? 'right' : a; }
	measureText(t) {
		const [w, a, d] = vn.measure(String(t), this._s.font);
		return { width: w, actualBoundingBoxLeft: 0, actualBoundingBoxRight: w, actualBoundingBoxAscent: a, actualBoundingBoxDescent: d, fontBoundingBoxAscent: a, fontBoundingBoxDescent: d, emHeightAscent: a, emHeightDescent: d, alphabeticBaseline: 0, hangingBaseline: a * 0.8, ideographicBaseline: -d };
	}
	createLinearGradient(x0, y0, x1, y1) { return new CanvasGradient(0, [x0, y0, x1, y1]); }
	createRadialGradient(x0, y0, r0, x1, y1, r1) { return new CanvasGradient(1, [x0, y0, r0, x1, y1, r1]); }
	createConicGradient(angle, x, y) { return new CanvasGradient(0, [x, y, x + Math.cos(angle), y + Math.sin(angle)]); }
	createPattern() { return new CanvasPattern(); }
	createImageData(w, h) { if (w instanceof ImageData) return new ImageData(w.width, w.height); return new ImageData(Math.abs(w), Math.abs(h)); }
	getImageData(x, y, w, h) { const b = vn.cvGet(this._id, x, y, w, h); return new ImageData(new Uint8ClampedArray(b.buffer, b.byteOffset, b.byteLength), w, h); }
	putImageData(img, dx, dy, rx = 0, ry = 0, rw = img.width, rh = img.height) { vn.cvPut(this._id, img.data, img.width, img.height, dx | 0, dy | 0, rx | 0, ry | 0, rw | 0, rh | 0); }
	drawImage(src, ...a) {
		let kind, sid, w, h;
		if (src instanceof G.HTMLCanvasElement || (src && src._isOffscreen)) { src._ensure && src._ensure(); kind = 0; sid = src._id; [w, h] = [src.width, src.height]; }
		else if (src && src._img) { kind = 1; sid = src._img.id; w = src._img.w; h = src._img.h; }
		else if (src instanceof ImageData) { this.putImageData(src, a[0], a[1]); return; }
		else return;
		let s, d;
		if (a.length <= 2) { s = [0, 0, w, h]; d = [a[0], a[1], w, h]; }
		else if (a.length <= 4) { s = [0, 0, w, h]; d = [a[0], a[1], a[2], a[3]]; }
		else { s = a.slice(0, 4); d = a.slice(4, 8); }
		vn.cvDraw(this._id, kind, sid, s[0], s[1], s[2], s[3], d[0], d[1], d[2], d[3], this._s.m, this._s.globalAlpha, this._s.imageSmoothingEnabled, this._s.globalCompositeOperation);
	}
	getContextAttributes() { return { alpha: true, desynchronized: false }; }
	isContextLost() { return false; }
}
for (const k of ['fillStyle', 'strokeStyle', 'lineWidth', 'font', 'textAlign', 'textBaseline', 'globalAlpha', 'globalCompositeOperation', 'imageSmoothingEnabled', 'imageSmoothingQuality', 'lineCap', 'lineJoin', 'miterLimit', 'shadowBlur', 'shadowColor', 'shadowOffsetX', 'shadowOffsetY', 'direction', 'letterSpacing', 'filter', 'lineDashOffset', 'fontKerning', 'textRendering', 'wordSpacing']) {
	Object.defineProperty(CanvasRenderingContext2D.prototype, k, { get() { return this._s[k]; }, set(v) { if (k === 'globalAlpha') v = Math.max(0, Math.min(1, Number(v))); if (k === 'lineWidth' && !(v > 0)) return; this._s[k] = v; }, configurable: true });
}
class HTMLCanvasElement extends HTMLElement {
	get width() { return canvasSize(this)[0]; }
	set width(v) { this.setAttribute('width', String(Math.max(0, v | 0))); }
	get height() { return canvasSize(this)[1]; }
	set height(v) { this.setAttribute('height', String(Math.max(0, v | 0))); }
	_attrChanged(n) { if ((n === 'width' || n === 'height') && this._ctx2d) { const [w, h] = canvasSize(this); vn.cvSize(this._id, w, h); } }
	_ensure() { if (!this._ctx2d) { const [w, h] = canvasSize(this); vn.cvSize(this._id, w, h); this._ctx2d = new CanvasRenderingContext2D(this); } }
	getContext(kind) {
		if (kind !== '2d') return null;
		this._ensure();
		return this._ctx2d;
	}
	toDataURL() {
		this._ensure();
		const b = vn.cvToPng(this._id);
		if (!b || !b.length) return 'data:,';
		let s = '';
		for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
		return 'data:image/png;base64,' + G.btoa(s);
	}
	toBlob(cb) {
		this._ensure();
		const b = vn.cvToPng(this._id);
		setTimeout(() => cb(b && b.length ? new Blob([b], { type: 'image/png' }) : null), 0);
	}
	transferControlToOffscreen() { this._ensure(); return this; }
	captureStream() { return null; }
}
TAGS.canvas = HTMLCanvasElement;
class OffscreenCanvas {
	constructor(w, h) { this._el = G.document.createElement('canvas'); this._el.width = w; this._el.height = h; Object.defineProperty(this, '_id', { value: this._el._id }); this._isOffscreen = true; }
	get width() { return this._el.width; }
	set width(v) { this._el.width = v; }
	get height() { return this._el.height; }
	set height(v) { this._el.height = v; }
	_ensure() { this._el._ensure(); }
	getContext(k) { return this._el.getContext(k); }
	convertToBlob() { return Promise.resolve(new Blob([])); }
	transferToImageBitmap() { return this; }
}
Object.assign(G, { CanvasRenderingContext2D, CanvasGradient, CanvasPattern, ImageData, Path2D, HTMLCanvasElement, OffscreenCanvas });

// ---- images: the engine draws <img> itself; drawImage needs the decoded pixels here too
const imageCache = new Map();
const loadImage = (url) => {
	let p = imageCache.get(url);
	if (!p) {
		p = G.fetch(url).then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); }).then((b) => {
			const res = vn.imgDecode(new Uint8Array(b));
			if (!res) throw new Error('cannot decode ' + url);
			return { id: res[0], w: res[1], h: res[2] };
		});
		imageCache.set(url, p);
	}
	return p;
};
const blobDataUrl = (u) => {
	const b = blobUrls.get(u);
	if (!b || !(b._b instanceof Uint8Array)) return null;
	if (!b._dataUrl) b._dataUrl = 'data:' + (b.type || 'application/octet-stream') + ';base64,' + G.btoa(vn.latin1Decode(b._b));
	return b._dataUrl;
};
class HTMLImageElement extends HTMLElement {
	setAttribute(n, v) {
		if (String(n).toLowerCase() === 'src') {
			const s = String(v);
			if (s.startsWith('blob:')) {
				const data = blobDataUrl(s);
				if (data) {
					this._blobSrc = s;
					super.setAttribute(n, data);
					return;
				}
			}
			this._blobSrc = null;
		}
		super.setAttribute(n, v);
	}
	get src() {
		if (this._blobSrc) return this._blobSrc;
		const s = vn.getAttr(this._id, 'src');
		return s ? new URL(s, G.location.href).href : '';
	}
	set src(v) { this.setAttribute('src', v); }
	get currentSrc() { return this.src; }
	get complete() { return !this._loading; }
	get naturalWidth() { return this._img ? this._img.w : 0; }
	get naturalHeight() { return this._img ? this._img.h : 0; }
	get width() { const a = vn.getAttr(this._id, 'width'); return a != null ? Number(a) : this.isConnected ? this.offsetWidth : this.naturalWidth; }
	set width(v) { this.setAttribute('width', String(v)); }
	get height() { const a = vn.getAttr(this._id, 'height'); return a != null ? Number(a) : this.isConnected ? this.offsetHeight : this.naturalHeight; }
	set height(v) { this.setAttribute('height', String(v)); }
	_attrChanged(n) { if (n === 'src') this._load(); }
	_connected() { if (!this._img && !this._loading && vn.getAttr(this._id, 'src')) this._load(); }
	_load() {
		const s = vn.getAttr(this._id, 'src');
		this._img = null;
		if (!s) { this._loading = null; return; }
		const url = new URL(s, G.location.href).href;
		const p = (this._loading = loadImage(url));
		p.then((img) => {
			if (this._loading !== p) return;
			this._img = img;
			this._loading = null;
			dispatch(this, new Event('load'));
		}, () => {
			if (this._loading !== p) return;
			this._loading = null;
			dispatch(this, new Event('error'));
		});
	}
	decode() { if (this._loading) return this._loading.then(() => undefined); return this._img ? Promise.resolve() : Promise.reject(new Error('EncodingError')); }
}
reflect(HTMLImageElement.prototype, [['alt', 'alt'], ['crossOrigin', 'crossorigin'], ['loading', 'loading'], ['decoding', 'decoding'], ['srcset', 'srcset'], ['sizes', 'sizes']]);
TAGS.img = HTMLImageElement;
G.HTMLImageElement = HTMLImageElement;
G.Image = function Image(w, h) { const el = G.document.createElement('img'); if (w != null) el.width = w; if (h != null) el.height = h; return el; };
G.Image.prototype = HTMLImageElement.prototype;
G.Option = function Option(text = '', value, defSel, sel) { const o = G.document.createElement('option'); o.text = text; if (value !== undefined) o.value = value; if (defSel) o.defaultSelected = true; if (sel) o.selected = true; return o; };
G.Option.prototype = HTMLOptionElement.prototype;
G.createImageBitmap = (src) => {
	if (src instanceof Blob) return src.arrayBuffer().then((b) => { const r = vn.imgDecode(new Uint8Array(b)); if (!r) throw new Error('cannot decode'); return { _img: { id: r[0], w: r[1], h: r[2] }, width: r[1], height: r[2], close() {} }; });
	if (src && src._img) return Promise.resolve({ _img: src._img, width: src._img.w, height: src._img.h, close() {} });
	return Promise.reject(new Error('createImageBitmap: unsupported source'));
};

// ---- URL, encoding
const ORIGIN = 'http://vibenative.localhost';
class URLSearchParams {
	constructor(init = '') {
		this._p = [];
		if (typeof init === 'string') {
			for (const part of init.replace(/^\?/, '').split('&')) {
				if (!part) continue;
				const i = part.indexOf('=');
				const dec = (s) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s; } };
				this._p.push(i < 0 ? [dec(part), ''] : [dec(part.slice(0, i)), dec(part.slice(i + 1))]);
			}
		} else if (init instanceof URLSearchParams) this._p = init._p.map((x) => x.slice());
		else if (Array.isArray(init)) this._p = init.map(([k, v]) => [String(k), String(v)]);
		else if (init && typeof init === 'object') this._p = Object.entries(init).map(([k, v]) => [k, String(v)]);
	}
	get(k) { const e = this._p.find((x) => x[0] === k); return e ? e[1] : null; }
	getAll(k) { return this._p.filter((x) => x[0] === k).map((x) => x[1]); }
	has(k) { return this._p.some((x) => x[0] === k); }
	set(k, v) { const i = this._p.findIndex((x) => x[0] === k); if (i < 0) this._p.push([k, String(v)]); else { this._p[i][1] = String(v); this._p = this._p.filter((x, j) => x[0] !== k || j === i); } this._u && this._u._sync(); }
	append(k, v) { this._p.push([k, String(v)]); this._u && this._u._sync(); }
	delete(k) { this._p = this._p.filter((x) => x[0] !== k); this._u && this._u._sync(); }
	sort() { this._p.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)); }
	forEach(fn, t) { for (const [k, v] of this._p) fn.call(t, v, k, this); }
	keys() { return this._p.map((x) => x[0])[Symbol.iterator](); }
	values() { return this._p.map((x) => x[1])[Symbol.iterator](); }
	entries() { return this._p.map((x) => x.slice())[Symbol.iterator](); }
	[Symbol.iterator]() { return this.entries(); }
	get size() { return this._p.length; }
	toString() { return this._p.map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&'); }
}
const URL_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*:)(?:\/\/(?:([^:@/?#]*)(?::([^@/?#]*))?@)?([^:/?#]*)(?::(\d*))?)?([^?#]*)(\?[^#]*)?(#.*)?$/;
const normPath = (p) => {
	const out = [];
	for (const seg of p.split('/')) {
		if (seg === '..') { if (out.length > 1) out.pop(); } else if (seg !== '.') out.push(seg);
	}
	let r = out.join('/');
	if (/\/\.\.?$/.test(p)) r += '/';
	return r.startsWith('/') ? r : '/' + r;
};
class URL {
	constructor(url, base) {
		url = String(url).trim();
		let m = URL_RE.exec(url);
		if (!m || (!/^(data|blob|about|javascript|mailto):/i.test(url) && m[1] && !url.slice(m[1].length).startsWith('//') && base !== undefined)) m = null;
		if (!m) {
			if (base === undefined) throw new TypeError('Invalid URL: ' + url);
			const b = base instanceof URL ? base : new URL(base);
			let path = b.pathname, search = b.search, hash = '';
			let rest = url;
			const hi = rest.indexOf('#'); if (hi >= 0) { hash = rest.slice(hi); rest = rest.slice(0, hi); }
			if (rest.startsWith('//')) return new URL(b.protocol + rest + hash);
			const qi = rest.indexOf('?');
			if (qi >= 0) { search = rest.slice(qi); rest = rest.slice(0, qi); } else if (rest) search = '';
			if (rest.startsWith('/')) path = rest;
			else if (rest) path = path.replace(/[^/]*$/, '') + rest;
			url = b.protocol + '//' + (b.username ? b.username + (b.password ? ':' + b.password : '') + '@' : '') + b.host + normPath(path) + search + hash;
			m = URL_RE.exec(url);
		}
		this.protocol = m[1].toLowerCase();
		this.username = m[2] || '';
		this.password = m[3] || '';
		this.hostname = (m[4] || '').toLowerCase();
		this.port = m[5] || '';
		const special = /^(https?|wss?|ftp|file):$/.test(this.protocol);
		this.pathname = special ? normPath(m[6] || '/') : m[6] || '';
		this._search = m[7] && m[7] !== '?' ? m[7] : '';
		this.hash = m[8] && m[8] !== '#' ? m[8] : '';
		this._sp = null;
	}
	get search() { return this._search; }
	set search(v) { v = String(v); this._search = v && v !== '?' ? (v.startsWith('?') ? v : '?' + v) : ''; this._sp = null; }
	get searchParams() { if (!this._sp) { this._sp = new URLSearchParams(this._search); this._sp._u = this; } return this._sp; }
	_sync() { const s = this._sp.toString(); this._search = s ? '?' + s : ''; }
	get host() { return this.hostname + (this.port ? ':' + this.port : ''); }
	set host(v) { const [h, p] = String(v).split(':'); this.hostname = h; this.port = p || ''; }
	get origin() { return /^(https?|wss?|ftp):$/.test(this.protocol) ? this.protocol + '//' + this.host : 'null'; }
	get href() { const auth = this.username ? this.username + (this.password ? ':' + this.password : '') + '@' : ''; const slashes = /^(data|blob|about|javascript|mailto):$/.test(this.protocol) ? '' : '//'; return this.protocol + slashes + auth + this.host + this.pathname + this._search + this.hash; }
	set href(v) { Object.assign(this, new URL(v)); }
	toString() { return this.href; }
	toJSON() { return this.href; }
	static canParse(u, b) { try { new URL(u, b); return true; } catch { return false; } }
}
const blobUrls = new Map();
let blobSeq = 0;
URL.createObjectURL = (b) => { const u = 'blob:' + ORIGIN + '/' + ++blobSeq; blobUrls.set(u, b); return u; };
URL.revokeObjectURL = (u) => { blobUrls.delete(u); };
G.URL = URL;
G.webkitURL = URL;
G.URLSearchParams = URLSearchParams;
class TextEncoder { get encoding() { return 'utf-8'; } encode(s = '') { return vn.utf8Encode(String(s)); } encodeInto(s, dst) { const b = this.encode(s); const n = Math.min(b.length, dst.length); dst.set(b.subarray(0, n)); return { read: s.length, written: n }; } }
class TextDecoder {
	constructor(label = 'utf-8') { this.encoding = String(label).toLowerCase(); this._latin1 = /^(latin1|iso-8859-1|ascii|us-ascii|windows-1252)$/.test(this.encoding); }
	decode(b) {
		if (b == null) return '';
		const u = b instanceof Uint8Array ? b : ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : new Uint8Array(b);
		if (this.encoding === 'utf-16le') { let s = ''; for (let i = 0; i + 1 < u.length; i += 2) s += String.fromCharCode(u[i] | (u[i + 1] << 8)); return s; }
		return this._latin1 ? vn.latin1Decode(u) : vn.utf8Decode(u);
	}
}
Object.assign(G, { TextEncoder, TextDecoder });
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
G.btoa = (s) => {
	s = String(s);
	let out = '';
	for (let i = 0; i < s.length; i += 3) {
		const a = s.charCodeAt(i), b = s.charCodeAt(i + 1), c = s.charCodeAt(i + 2);
		if (a > 255 || b > 255 || c > 255) throw new Error('InvalidCharacterError');
		const n = (a << 16) | ((b || 0) << 8) | (c || 0);
		out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < s.length ? B64[(n >> 6) & 63] : '=') + (i + 2 < s.length ? B64[n & 63] : '=');
	}
	return out;
};
G.atob = (s) => {
	s = String(s).replace(/[\s=]/g, '');
	let out = '', bits = 0, n = 0;
	for (const ch of s) {
		const v = B64.indexOf(ch === '-' ? '+' : ch === '_' ? '/' : ch);
		if (v < 0) throw new Error('InvalidCharacterError');
		n = (n << 6) | v; bits += 6;
		if (bits >= 8) { bits -= 8; out += String.fromCharCode((n >> bits) & 255); }
	}
	return out;
};
const bytesFromB64 = (s) => { const t = G.atob(s); const u = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) u[i] = t.charCodeAt(i); return u; };

// ---- Blob, fetch
class Blob {
	constructor(parts = [], opts = {}) {
		const chunks = parts.map((p) => (p instanceof Blob ? p._b : typeof p === 'string' ? vn.utf8Encode(p) : p instanceof ArrayBuffer ? new Uint8Array(p) : ArrayBuffer.isView(p) ? new Uint8Array(p.buffer, p.byteOffset, p.byteLength) : vn.utf8Encode(String(p))));
		const n = chunks.reduce((a, c) => a + c.length, 0);
		this._b = new Uint8Array(n);
		let o = 0;
		for (const c of chunks) { this._b.set(c, o); o += c.length; }
		this.type = opts.type || '';
	}
	get size() { return this._b.length; }
	arrayBuffer() { return Promise.resolve(this._b.slice().buffer); }
	bytes() { return Promise.resolve(this._b.slice()); }
	text() { return Promise.resolve(vn.utf8Decode(this._b)); }
	slice(a = 0, b = this._b.length, type = '') { const x = new Blob([], { type }); x._b = this._b.slice(a, b); return x; }
	stream() { return new ReadableStream({ _bytes: Promise.resolve(this._b) }); }
}
// whole-body streams: enough for fetch bodies, Blob.stream() and (De)CompressionStream pipes
class ReadableStream {
	constructor(src = {}) {
		if (src._bytes) { this._p = src._bytes; return; }
		const chunks = [];
		let close;
		this._p = new Promise((res) => { close = res; });
		const ctl = { enqueue: (c) => chunks.push(c instanceof Uint8Array ? c : typeof c === 'string' ? vn.utf8Encode(c) : new Uint8Array(c)), close: () => close(concatBytes(chunks)), error: () => close(new Uint8Array(0)), desiredSize: 1 };
		Promise.resolve().then(() => src.start && src.start(ctl)).then(async () => {
			if (src.pull) { for (let i = 0; i < 1e6 && !ctl._done; i++) { const n = chunks.length; await src.pull(ctl); if (chunks.length === n) break; } }
		});
		const origClose = ctl.close;
		ctl.close = () => { ctl._done = true; origClose(); };
	}
	_bytes() { return this._p; }
	get locked() { return false; }
	getReader() { let done = false; return { read: () => (done ? Promise.resolve({ done: true, value: undefined }) : this._p.then((b) => ((done = true), { done: false, value: b }))), releaseLock() {}, cancel() { return Promise.resolve(); }, closed: this._p.then(() => undefined) }; }
	pipeThrough(t) { return t._pipe(this); }
	pipeTo(w) { return this._p.then((b) => w.write && w.write(b)).then(() => w.close && w.close()); }
	tee() { return [this, new ReadableStream({ _bytes: this._p })]; }
	cancel() { return Promise.resolve(); }
	async *[Symbol.asyncIterator]() { yield await this._p; }
}
const concatBytes = (chunks) => { const n = chunks.reduce((a, c) => a + c.length, 0); const o = new Uint8Array(n); let k = 0; for (const c of chunks) { o.set(c, k); k += c.length; } return o; };
class DecompressionStream { constructor(f) { this.format = f; } _pipe(rs) { return new ReadableStream({ _bytes: rs._bytes().then((b) => { const r = vn.inflate(b, this.format, false); if (!r) throw new TypeError('DecompressionStream: corrupt data'); return r; }) }); } }
class CompressionStream { constructor(f) { this.format = f; } _pipe(rs) { return new ReadableStream({ _bytes: rs._bytes().then((b) => vn.inflate(b, this.format, true)) }); } }
class TextDecoderStream { constructor() {} _pipe(rs) { const p = rs._bytes().then((b) => vn.utf8Decode(b)); return { _bytes: () => p.then((t) => vn.utf8Encode(t)), getReader: () => { let d = false; return { read: () => (d ? Promise.resolve({ done: true }) : p.then((t) => ((d = true), { done: false, value: t }))), releaseLock() {} }; } }; } }
Object.assign(G, { ReadableStream, DecompressionStream, CompressionStream, TextDecoderStream });
class File extends Blob { constructor(parts, name, opts = {}) { super(parts, opts); this.name = name; this.lastModified = opts.lastModified || Date.now(); } }
class FileReader extends EventTarget {
	constructor() { super(); this.result = null; this.readyState = 0; this.error = null; }
	_done(v) { this.result = v; this.readyState = 2; const e = new ProgressEvent('load'); dispatch(this, e); dispatch(this, new ProgressEvent('loadend')); }
	readAsArrayBuffer(b) { b.arrayBuffer().then((v) => this._done(v)); }
	readAsText(b) { b.text().then((v) => this._done(v)); }
	readAsDataURL(b) { b.arrayBuffer().then((v) => { const u = new Uint8Array(v); let s = ''; for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); this._done('data:' + (b.type || 'application/octet-stream') + ';base64,' + G.btoa(s)); }); }
	readAsBinaryString(b) { b.arrayBuffer().then((v) => this._done(vn.latin1Decode(new Uint8Array(v)))); }
	abort() {}
}
defineOn(FileReader.prototype, ['load', 'loadend', 'error', 'progress', 'abort', 'loadstart']);
class Headers {
	constructor(init) { this._h = new Map(); if (init instanceof Headers) init.forEach((v, k) => this.set(k, v)); else if (Array.isArray(init)) for (const [k, v] of init) this.append(k, v); else if (init) for (const k of Object.keys(init)) this.set(k, init[k]); }
	get(k) { return this._h.get(String(k).toLowerCase()) ?? null; }
	set(k, v) { this._h.set(String(k).toLowerCase(), String(v)); }
	append(k, v) { const o = this.get(k); this.set(k, o == null ? v : o + ', ' + v); }
	has(k) { return this._h.has(String(k).toLowerCase()); }
	delete(k) { this._h.delete(String(k).toLowerCase()); }
	forEach(fn, t) { for (const [k, v] of this._h) fn.call(t, v, k, this); }
	entries() { return this._h.entries(); }
	keys() { return this._h.keys(); }
	values() { return this._h.values(); }
	[Symbol.iterator]() { return this._h.entries(); }
}
class Response {
	constructor(body = null, init = {}) {
		this._p = body instanceof ReadableStream ? body._bytes() : null;
		this._b = this._p ? new Uint8Array(0) : body == null ? new Uint8Array(0) : body instanceof Uint8Array ? body : body instanceof Blob ? body._b : body instanceof ArrayBuffer ? new Uint8Array(body) : ArrayBuffer.isView(body) ? new Uint8Array(body.buffer, body.byteOffset, body.byteLength) : vn.utf8Encode(String(body));
		this.status = init.status ?? 200;
		this.statusText = init.statusText ?? '';
		this.headers = init.headers instanceof Headers ? init.headers : new Headers(init.headers);
		this.url = init.url || '';
		this.type = 'basic';
		this.redirected = false;
		this.bodyUsed = false;
	}
	get ok() { return this.status >= 200 && this.status < 300; }
	_whole() { this.bodyUsed = true; return this._p ? this._p : Promise.resolve(this._b); }
	get body() { return new ReadableStream({ _bytes: this._p || Promise.resolve(this._b) }); }
	arrayBuffer() { return this._whole().then((b) => b.slice().buffer); }
	bytes() { return this._whole().then((b) => b.slice()); }
	text() { return this._whole().then((b) => vn.utf8Decode(b)); }
	json() { return this.text().then((t) => JSON.parse(t)); }
	blob() { return this._whole().then((b) => new Blob([b], { type: this.headers.get('content-type') || '' })); }
	clone() { return new Response(this._b.slice(), { status: this.status, statusText: this.statusText, headers: new Headers(this.headers), url: this.url }); }
	static json(v, init) { return new Response(JSON.stringify(v), Object.assign({ headers: { 'content-type': 'application/json' } }, init)); }
	static error() { return new Response(null, { status: 0 }); }
}
class Request {
	constructor(input, init = {}) {
		this.url = input instanceof Request ? input.url : String(input);
		this.method = (init.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
		this.headers = new Headers(init.headers || (input instanceof Request ? input.headers : undefined));
		this.body = init.body ?? null;
		this.signal = init.signal || null;
	}
	clone() { return new Request(this, { body: this.body }); }
}
const pendingFetch = new Map();
G.fetch = (input, init = {}) => {
	const req = input instanceof Request ? input : new Request(input, init);
	let url = req.url;
	if (url.startsWith('data:')) {
		const m = /^data:([^,]*?)(;base64)?,(.*)$/s.exec(url);
		if (!m) return Promise.reject(new TypeError('bad data URL'));
		const body = m[2] ? bytesFromB64(m[3]) : vn.utf8Encode(decodeURIComponent(m[3]));
		return Promise.resolve(new Response(body, { headers: { 'content-type': m[1] || 'text/plain', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'credentialless' }, url }));
	}
	if (url.startsWith('blob:')) {
		const b = blobUrls.get(url);
		return b ? Promise.resolve(new Response(b._b, { headers: { 'content-type': b.type, 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'credentialless' }, url })) : Promise.reject(new TypeError('Failed to fetch'));
	}
	const abs = new URL(url, G.location.href);
	// the page's own origin is the app root on disk
	const target = abs.origin === ORIGIN ? abs.pathname : abs.href;
	const hdr = {};
	req.headers.forEach((v, k) => { hdr[k] = v; });
	let body = req.body ?? init.body ?? null;
	if (typeof body === 'string') body = vn.utf8Encode(body);
	else if (body instanceof Blob) body = body._b;
	else if (body instanceof ArrayBuffer) body = new Uint8Array(body);
	else if (body instanceof URLSearchParams) body = vn.utf8Encode(body.toString());
	return new Promise((resolve, reject) => {
		const id = vn.fetch(target, req.method, JSON.stringify(hdr), body);
		pendingFetch.set(id, { resolve, reject, url: abs.href });
		if (req.signal) req.signal.addEventListener('abort', () => { if (pendingFetch.delete(id)) reject(new DOMException('The operation was aborted.', 'AbortError')); });
	});
};
G.__vnFetchDone = (id, status, headers, body, error) => {
	const p = pendingFetch.get(id);
	if (!p) return;
	pendingFetch.delete(id);
	if (error != null) { p.reject(new TypeError('Failed to fetch: ' + error)); return; }
	let h = {};
	try { h = JSON.parse(headers); } catch {}
	if (!h['cross-origin-opener-policy']) h['cross-origin-opener-policy'] = 'same-origin';
	if (!h['cross-origin-embedder-policy']) h['cross-origin-embedder-policy'] = 'credentialless';
	p.resolve(new Response(body || new Uint8Array(0), { status, headers: h, url: p.url }));
};
class XMLHttpRequest extends EventTarget {
	constructor() { super(); this.readyState = 0; this.status = 0; this.responseType = ''; this.response = null; this.responseText = ''; this._h = {}; this.timeout = 0; this.withCredentials = false; this.upload = new EventTarget(); }
	open(m, u, async = true) { this._m = m; this._u = u; this.readyState = 1; }
	setRequestHeader(k, v) { this._h[k] = v; }
	getResponseHeader(k) { return this._res ? this._res.headers.get(k) : null; }
	getAllResponseHeaders() { let s = ''; if (this._res) this._res.headers.forEach((v, k) => { s += k + ': ' + v + '\r\n'; }); return s; }
	overrideMimeType() {}
	abort() { this._aborted = true; }
	send(body) {
		G.fetch(this._u, { method: this._m, headers: this._h, body }).then(async (r) => {
			if (this._aborted) return;
			this._res = r;
			this.status = r.status;
			this.statusText = r.statusText;
			const buf = await r.arrayBuffer();
			if (this.responseType === 'arraybuffer') this.response = buf;
			else if (this.responseType === 'blob') this.response = new Blob([buf]);
			else { this.responseText = vn.utf8Decode(new Uint8Array(buf)); this.response = this.responseType === 'json' ? JSON.parse(this.responseText) : this.responseText; }
			this.readyState = 4;
			dispatch(this, new Event('readystatechange'));
			dispatch(this, new ProgressEvent('load', { loaded: buf.byteLength, total: buf.byteLength }));
			dispatch(this, new ProgressEvent('loadend'));
		}, () => { this.readyState = 4; dispatch(this, new Event('readystatechange')); dispatch(this, new ProgressEvent('error')); dispatch(this, new ProgressEvent('loadend')); });
	}
}
defineOn(XMLHttpRequest.prototype, ['readystatechange', 'load', 'loadend', 'error', 'progress', 'abort', 'timeout', 'loadstart']);
XMLHttpRequest.DONE = 4;
class DOMException extends Error { constructor(msg = '', name = 'Error') { super(msg); this.name = name; this.code = 0; } }
class AbortSignal extends EventTarget {
	constructor() { super(); this.aborted = false; this.reason = undefined; }
	throwIfAborted() { if (this.aborted) throw this.reason; }
	static abort(r) { const c = new AbortController(); c.abort(r); return c.signal; }
	static timeout(ms) { const c = new AbortController(); setTimeout(() => c.abort(new DOMException('timeout', 'TimeoutError')), ms); return c.signal; }
	static any(list) { const c = new AbortController(); for (const s of list) { if (s.aborted) { c.abort(s.reason); break; } s.addEventListener('abort', () => c.abort(s.reason)); } return c.signal; }
}
defineOn(AbortSignal.prototype, ['abort']);
class AbortController {
	constructor() { this.signal = new AbortSignal(); }
	abort(r) { const s = this.signal; if (s.aborted) return; s.aborted = true; s.reason = r ?? new DOMException('The operation was aborted.', 'AbortError'); dispatch(s, new Event('abort')); }
}
Object.assign(G, { Blob, File, FileReader, Headers, Response, Request, XMLHttpRequest, DOMException, AbortSignal, AbortController });

// ---- document
let pendingLock = null, pendingFull = null, lockEl = null, fullEl = null;
let docTitle = '';
class Document extends Node {
	get documentElement() { return wrap(vn.root()); }
	get head() { return wrap(vn.head()); }
	get body() { return wrap(vn.body()); }
	get defaultView() { return G; }
	get readyState() { return G.__vnLoaded ? 'complete' : 'interactive'; }
	get visibilityState() { return 'visible'; }
	get hidden() { return false; }
	get activeElement() { return wrap(vn.active()) || this.body; }
	get pointerLockElement() { return lockEl; }
	get fullscreenElement() { return fullEl; }
	get webkitFullscreenElement() { return fullEl; }
	get fullscreenEnabled() { return true; }
	get pointerLockEnabled() { return true; }
	get title() { return docTitle; }
	set title(v) { docTitle = String(v); vn.emit('title', docTitle); }
	get cookie() { return ''; }
	set cookie(_) {}
	get location() { return G.location; }
	get URL() { return G.location.href; }
	get documentURI() { return G.location.href; }
	get baseURI() { return G.location.href; }
	get referrer() { return ''; }
	get characterSet() { return 'UTF-8'; }
	get compatMode() { return 'CSS1Compat'; }
	get contentType() { return 'text/html'; }
	get styleSheets() { return []; }
	get scrollingElement() { return this.documentElement; }
	get forms() { return this.querySelectorAll('form'); }
	get images() { return this.querySelectorAll('img'); }
	get links() { return this.querySelectorAll('a[href]'); }
	get fonts() { return fontSet; }
	get implementation() { return { createHTMLDocument: () => this, hasFeature: () => true }; }
	createElement(tag, opts) {
		const t = String(tag).toLowerCase();
		const el = wrap(vn.create(t));
		if (opts && opts.is) el.setAttribute('is', opts.is);
		return el;
	}
	createElementNS(ns, tag) {
		if (ns === 'http://www.w3.org/2000/svg') return wrap(vn.createSvg(String(tag).replace(/^svg:/, '')));
		return this.createElement(tag);
	}
	createTextNode(s) { return new Text(s); }
	createComment(s) { return new Comment(s); }
	createDocumentFragment() { return new DocumentFragment(); }
	createEvent(kind) { const e = new (G[kind] || Event)(''); e.initEvent = (t, b, c) => { e.type = t; e.bubbles = !!b; e.cancelable = !!c; }; e.initCustomEvent = (t, b, c, d) => { e.initEvent(t, b, c); e.detail = d; }; e.initMouseEvent = e.initEvent; e.initKeyboardEvent = e.initEvent; return e; }
	createRange() { return new Range(); }
	createTreeWalker(root, show = 0xffffffff, filter = null) { return new TreeWalker(root, show, filter); }
	createNodeIterator(root, show, filter) { return new TreeWalker(root, show, filter); }
	getElementById(id) { if (!id) return null; const r = vn.queryAll(0, '[id="' + String(id).replace(/["\\]/g, '\\$&') + '"]', true); return r.length ? wrap(r[0]) : null; }
	getElementsByName(n) { return this.querySelectorAll('[name="' + String(n).replace(/["\\]/g, '\\$&') + '"]'); }
	elementFromPoint(x, y) { return wrap(vn.elementAt(x, y)); }
	elementsFromPoint(x, y) { const e = this.elementFromPoint(x, y); const out = []; for (let n = e; n; n = n.parentElement) out.push(n); return out; }
	caretRangeFromPoint() { return null; }
	getSelection() { return selection; }
	hasFocus() { return true; }
	execCommand() { return false; }
	queryCommandSupported() { return false; }
	exitPointerLock() { if (lockEl || pendingLock) vn.emit('pointerlock', 'false'); pendingLock = null; }
	exitFullscreen() { if (fullEl || pendingFull) vn.emit('fullscreen', 'false'); pendingFull = null; return Promise.resolve(); }
	webkitExitFullscreen() { return this.exitFullscreen(); }
	importNode(n, deep) { return n.cloneNode(deep); }
	adoptNode(n) { n.remove(); return n; }
	open() { return this; }
	write(html) { this.body.insertAdjacentHTML('beforeend', html); }
	writeln(html) { this.write(html + '\n'); }
	close() {}
	startViewTransition(cb) { const p = Promise.resolve().then(() => cb && cb()); return { finished: p, ready: p, updateCallbackDone: p, skipTransition() {} }; }
}
G.Document = Document;
G.HTMLDocument = Document;
const fontSet = Object.assign(new EventTarget(), { ready: Promise.resolve(), status: 'loaded', load: () => Promise.resolve([]), check: () => true, add() {}, delete() {}, clear() {}, forEach() {}, has: () => false, size: 0 });
G.FontFace = class FontFace { constructor(family, src) { this.family = family; this.src = src; this.status = 'loaded'; this.loaded = Promise.resolve(this); } load() { return Promise.resolve(this); } };
class Range {
	constructor() { this.startContainer = null; this.startOffset = 0; this.endContainer = null; this.endOffset = 0; this.collapsed = true; }
	setStart(n, o) { this.startContainer = n; this.startOffset = o; }
	setEnd(n, o) { this.endContainer = n; this.endOffset = o; this.collapsed = false; }
	selectNode(n) { this.startContainer = this.endContainer = n; }
	selectNodeContents(n) { this.startContainer = this.endContainer = n; this.collapsed = false; }
	collapse() { this.collapsed = true; }
	cloneRange() { return Object.assign(new Range(), this); }
	createContextualFragment(html) { const ctx = this.startContainer && this.startContainer.nodeType === 1 ? this.startContainer : G.document.body; return wrap(vn.parse(ctx._id, String(html))); }
	getBoundingClientRect() { return this.startContainer && this.startContainer.getBoundingClientRect ? this.startContainer.getBoundingClientRect() : new DOMRect(); }
	getClientRects() { return [this.getBoundingClientRect()]; }
	deleteContents() {}
	extractContents() { return new DocumentFragment(); }
	insertNode(n) { if (this.startContainer) this.startContainer.insertBefore(n, this.startContainer.childNodes[this.startOffset] || null); }
	toString() { return this.startContainer ? this.startContainer.textContent : ''; }
	detach() {}
}
G.Range = Range;
const selection = { rangeCount: 0, isCollapsed: true, type: 'None', anchorNode: null, focusNode: null, removeAllRanges() {}, addRange() {}, getRangeAt() { return new Range(); }, collapse() {}, selectAllChildren() {}, toString: () => '', empty() {}, extend() {}, deleteFromDocument() {} };
class TreeWalker {
	constructor(root, show, filter) { this.root = root; this.whatToShow = show; this.filter = filter; this.currentNode = root; }
	_ok(n) {
		const bit = 1 << (n.nodeType - 1);
		if (!(this.whatToShow & bit)) return false;
		const f = this.filter && (this.filter.acceptNode || this.filter);
		return !f || f.call(this.filter, n) === 1;
	}
	nextNode() {
		let n = this.currentNode;
		for (;;) {
			let nx = n.firstChild;
			if (!nx) { while (n && n !== this.root && !n.nextSibling) n = n.parentNode; if (!n || n === this.root) return null; nx = n.nextSibling; }
			n = nx;
			if (this._ok(n)) return (this.currentNode = n);
		}
	}
	firstChild() { const c = this.currentNode.firstChild; if (c) this.currentNode = c; return c; }
	nextSibling() { const c = this.currentNode.nextSibling; if (c) this.currentNode = c; return c; }
	parentNode() { const c = this.currentNode.parentNode; if (c && c !== this.root.parentNode) this.currentNode = c; return c; }
	previousNode() { return null; }
}
G.NodeFilter = { FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3, SHOW_ALL: 0xffffffff, SHOW_ELEMENT: 1, SHOW_TEXT: 4, SHOW_COMMENT: 128 };
G.TreeWalker = TreeWalker;
G.document = wrap(vn.document());
// XML documents (DOMParser with an XML type): a small case-preserving tree in JS, separate from the
// rendered document, with the read API parsers use
const xmlEnt = (t) => t.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[e.toLowerCase()]);
class XNode {
	constructor(type, name) { this.nodeType = type; this.nodeName = name; this.childNodes = []; this.parentNode = null; this._attrs = []; this.data = ''; }
	get tagName() { return this.nodeType === 1 ? this.nodeName : undefined; }
	get localName() { return this.nodeName.replace(/^.*:/, ''); }
	get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
	get firstChild() { return this.childNodes[0] || null; }
	get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
	get firstElementChild() { return this.children[0] || null; }
	get lastElementChild() { const c = this.children; return c[c.length - 1] || null; }
	get childElementCount() { return this.children.length; }
	get parentElement() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null; }
	_sib(d, el) { const p = this.parentNode; if (!p) return null; const a = p.childNodes; for (let i = a.indexOf(this) + d; i >= 0 && i < a.length; i += d) if (!el || a[i].nodeType === 1) return a[i]; return null; }
	get nextSibling() { return this._sib(1, false); }
	get previousSibling() { return this._sib(-1, false); }
	get nextElementSibling() { return this._sib(1, true); }
	get previousElementSibling() { return this._sib(-1, true); }
	get textContent() { return this.nodeType === 3 || this.nodeType === 4 || this.nodeType === 8 ? this.data : this.childNodes.map((n) => (n.nodeType === 8 ? '' : n.textContent)).join(''); }
	set textContent(v) { const t = new XNode(3, '#text'); t.data = String(v); t.parentNode = this; this.childNodes = [t]; }
	get nodeValue() { return this.nodeType === 1 ? null : this.data; }
	get attributes() { const a = this._attrs.map(([name, value]) => ({ name, localName: name, value, nodeName: name, nodeValue: value })); a.getNamedItem = (n) => a.find((x) => x.name === n) || null; a.item = (i) => a[i] || null; return a; }
	getAttribute(n) { const a = this._attrs.find((x) => x[0] === n); return a ? a[1] : null; }
	getAttributeNS(_, n) { return this.getAttribute(n); }
	hasAttribute(n) { return this._attrs.some((x) => x[0] === n); }
	setAttribute(n, v) { const a = this._attrs.find((x) => x[0] === n); if (a) a[1] = String(v); else this._attrs.push([n, String(v)]); }
	removeAttribute(n) { this._attrs = this._attrs.filter((x) => x[0] !== n); }
	getAttributeNames() { return this._attrs.map((x) => x[0]); }
	appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.childNodes.push(c); return c; }
	removeChild(c) { const i = this.childNodes.indexOf(c); if (i >= 0) this.childNodes.splice(i, 1); c.parentNode = null; return c; }
	_all() { const out = []; const walk = (n) => { for (const c of n.childNodes) if (c.nodeType === 1) { out.push(c); walk(c); } }; walk(this); return out; }
	getElementsByTagName(t) { return this._all().filter((e) => t === '*' || e.nodeName === t || e.localName === t); }
	getElementsByTagNameNS(_, t) { return this.getElementsByTagName(t); }
	_match(sel) {
		// compound: tag, #id, .class, [attr], [attr=value]
		const m = /^([\w:*-]*)((?:[#.][\w-]+|\[[^\]]+\])*)$/.exec(sel.trim());
		if (!m) return false;
		if (m[1] && m[1] !== '*' && this.nodeName !== m[1] && this.localName !== m[1]) return false;
		for (const part of m[2].match(/[#.][\w-]+|\[[^\]]+\]/g) || []) {
			if (part[0] === '#' && this.getAttribute('id') !== part.slice(1)) return false;
			if (part[0] === '.' && !(this.getAttribute('class') || '').split(/\s+/).includes(part.slice(1))) return false;
			if (part[0] === '[') { const [k, v] = part.slice(1, -1).split('='); const val = this.getAttribute(k.trim()); if (val == null || (v !== undefined && val !== v.trim().replace(/^["']|["']$/g, ''))) return false; }
		}
		return true;
	}
	matches(sel) { return String(sel).split(',').some((alt) => { const parts = alt.trim().split(/\s*(>)\s*|\s+/).filter(Boolean); let el = this; let i = parts.length - 1; if (!el._match(parts[i])) return false; i--; while (i >= 0) { if (parts[i] === '>') { el = el.parentElement; i--; if (!el || !el._match(parts[i])) return false; i--; } else { let p = el.parentElement; while (p && !p._match(parts[i])) p = p.parentElement; if (!p) return false; el = p; i--; } } return true; }); }
	querySelectorAll(sel) { return this._all().filter((e) => e.matches(sel)); }
	querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
	closest(sel) { for (let e = this; e && e.nodeType === 1; e = e.parentNode) if (e.matches(sel)) return e; return null; }
	get outerHTML() { if (this.nodeType === 3) return this.data.replace(/&/g, '&amp;').replace(/</g, '&lt;'); if (this.nodeType !== 1) return ''; const a = this._attrs.map(([k, v]) => ` ${k}="${v.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`).join(''); return this.childNodes.length ? `<${this.nodeName}${a}>${this.innerHTML}</${this.nodeName}>` : `<${this.nodeName}${a}/>`; }
	get innerHTML() { return this.childNodes.map((c) => c.outerHTML).join(''); }
}
const parseXml = (src) => {
	const doc = new XNode(9, '#document');
	let cur = doc, i = 0, err = null;
	const add = (n) => { n.parentNode = cur; cur.childNodes.push(n); };
	while (i < src.length) {
		const lt = src.indexOf('<', i);
		const text = src.slice(i, lt < 0 ? src.length : lt);
		if (text && cur !== doc) { const t = new XNode(3, '#text'); t.data = xmlEnt(text); add(t); }
		if (lt < 0) break;
		if (src.startsWith('<!--', lt)) { const e = src.indexOf('-->', lt); const c = new XNode(8, '#comment'); c.data = src.slice(lt + 4, e < 0 ? src.length : e); add(c); i = e < 0 ? src.length : e + 3; continue; }
		if (src.startsWith('<![CDATA[', lt)) { const e = src.indexOf(']]>', lt); const c = new XNode(4, '#cdata-section'); c.data = src.slice(lt + 9, e < 0 ? src.length : e); add(c); i = e < 0 ? src.length : e + 3; continue; }
		if (src[lt + 1] === '?' || src[lt + 1] === '!') { const e = src.indexOf('>', lt); i = e < 0 ? src.length : e + 1; continue; }
		const gt = src.indexOf('>', lt);
		if (gt < 0) { err = 'unclosed tag'; break; }
		let tag = src.slice(lt + 1, gt);
		if (tag[0] === '/') {
			const name = tag.slice(1).trim();
			if (cur.nodeName !== name) { err = 'mismatched </' + name + '>'; break; }
			cur = cur.parentNode;
			i = gt + 1;
			continue;
		}
		// attribute values may contain '>'
		let end = gt;
		while ((tag.match(/"/g) || []).length % 2 || (tag.match(/'/g) || []).length % 2) { end = src.indexOf('>', end + 1); if (end < 0) { err = 'unclosed attribute'; break; } tag = src.slice(lt + 1, end); }
		if (err) break;
		const self = tag.endsWith('/');
		if (self) tag = tag.slice(0, -1);
		const nm = /^([^\s/>]+)/.exec(tag);
		if (!nm) { err = 'bad tag'; break; }
		const el = new XNode(1, nm[1]);
		const re = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
		let am;
		while ((am = re.exec(tag.slice(nm[1].length)))) el._attrs.push([am[1], xmlEnt(am[3] ?? am[4] ?? '')]);
		add(el);
		if (!self) cur = el;
		i = end + 1;
	}
	if (!err && cur !== doc) err = 'unclosed <' + cur.nodeName + '>';
	if (err) { const pe = new XNode(1, 'parsererror'); pe.textContent = err; doc.childNodes = [pe]; pe.parentNode = doc; }
	Object.defineProperty(doc, 'documentElement', { get: () => doc.firstElementChild });
	return doc;
};
G.DOMParser = class DOMParser {
	parseFromString(s, type = 'text/html') {
		if (/xml|svg/.test(type)) return parseXml(String(s));
		const f = wrap(vn.parse(G.document.body._id, String(s).replace(/^[\s\S]*<body[^>]*>/i, '').replace(/<\/body>[\s\S]*$/i, '')));
		const body = G.document.createElement('body');
		body.appendChild(f);
		return { body, documentElement: body, head: G.document.createElement('head'), querySelector: (q) => body.querySelector(q), querySelectorAll: (q) => body.querySelectorAll(q), getElementById: (id) => body.querySelector('#' + cssEscape(id)), title: '' };
	}
};
G.XMLSerializer = class XMLSerializer { serializeToString(n) { return n.outerHTML ?? n.textContent; } };

// ---- window
const vp = () => vn.viewport();
Object.defineProperties(G, {
	innerWidth: { get: () => vp()[3], configurable: true },
	innerHeight: { get: () => vp()[4], configurable: true },
	outerWidth: { get: () => vp()[3], configurable: true },
	outerHeight: { get: () => vp()[4], configurable: true },
	devicePixelRatio: { get: () => vp()[2], configurable: true },
	scrollX: { value: 0, configurable: true, writable: true },
	scrollY: { value: 0, configurable: true, writable: true },
	pageXOffset: { value: 0, configurable: true, writable: true },
	pageYOffset: { value: 0, configurable: true, writable: true },
	screenX: { value: 0, configurable: true, writable: true },
	screenY: { value: 0, configurable: true, writable: true },
	isSecureContext: { value: true, configurable: true },
	crossOriginIsolated: { value: true, configurable: true },
	origin: { value: ORIGIN, configurable: true },
	closed: { value: false, configurable: true },
	name: { value: '', configurable: true, writable: true },
});
G.screen = Object.defineProperties({ colorDepth: 24, pixelDepth: 24, orientation: { type: 'landscape-primary', angle: 0, addEventListener() {} } }, {
	width: { get: () => vp()[3] }, height: { get: () => vp()[4] }, availWidth: { get: () => vp()[3] }, availHeight: { get: () => vp()[4] }, availLeft: { value: 0 }, availTop: { value: 0 },
});
for (const k of ['addEventListener', 'removeEventListener', 'dispatchEvent']) G[k] = EventTarget.prototype[k];
defineOn(G, EVENT_TYPES);
G.location = Object.assign(new URL(ORIGIN + '/'), { assign() {}, replace() {}, reload() {} });
G.history = { length: 1, state: null, pushState(s) { this.state = s; }, replaceState(s) { this.state = s; }, back() {}, forward() {}, go() {}, scrollRestoration: 'auto' };
const cores = vp()[5] || 8;
G.navigator = {
	userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 vibeNative/1',
	appVersion: '5.0 (X11; Linux x86_64) vibeNative/1', appName: 'Netscape', vendor: 'vibeOS', product: 'Gecko',
	platform: 'Linux x86_64', language: 'en-US', languages: ['en-US', 'en'], onLine: true, cookieEnabled: false,
	hardwareConcurrency: cores, deviceMemory: 8, maxTouchPoints: 0, webdriver: false, pdfViewerEnabled: false,
	userAgentData: { brands: [{ brand: 'vibeNative', version: '1' }], mobile: false, platform: 'Linux', getHighEntropyValues: () => Promise.resolve({}) },
	clipboard: { writeText(t) { vn.clipboardSet(String(t)); return Promise.resolve(); }, readText() { return Promise.resolve(vn.clipboardGet()); }, write() { return Promise.resolve(); }, read() { return Promise.resolve([]); } },
	storage: { estimate: () => Promise.resolve({ quota: 1 << 30, usage: 0 }), persist: () => Promise.resolve(true), persisted: () => Promise.resolve(true) },
	permissions: { query: () => Promise.resolve({ state: 'granted', addEventListener() {} }) },
	mediaDevices: { getUserMedia: () => Promise.reject(new DOMException('no media devices', 'NotFoundError')), enumerateDevices: () => Promise.resolve([]), addEventListener() {} },
	getGamepads: () => [],
	vibrate: () => false,
	sendBeacon: () => true,
	keyboard: { lock: () => Promise.resolve(), unlock() {}, getLayoutMap: () => Promise.resolve(new Map()) },
	locks: { request: (n, o, cb) => Promise.resolve((cb || o)({ name: n })) },
	serviceWorker: undefined,
};
G.alert = (m) => vn.print('alert', String(m));
G.__vibeNativeHasHostApp = (cmd) => typeof vn.hasHostApp === 'function' ? Boolean(vn.hasHostApp(String(cmd || ''))) : false;
G.__vibeNativeWasmHotReload = (filename) => {
	const name = String(filename || '');
	vn.print('hmr', 'wasm hot reload: ' + name);
	dispatch(G, new CustomEvent('vibenative:wasm-hot-reload', { detail: { filename: name, url: '/vibedos-wasm/' + name } }));
};
G.__vibeNativeLaunchXfceApp = (cmd, args = [], env = {}) => {
	if (typeof vn.launchXfceApp !== 'function') return { ok: false, error: 'host app bridge unavailable' };
	try {
		return JSON.parse(vn.launchXfceApp(String(cmd || ''), Array.isArray(args) ? args : [], env && typeof env === 'object' ? env : {}));
	} catch (e) {
		return { ok: false, error: String(e) };
	}
};
G.confirm = (m) => { vn.print('confirm', String(m)); return true; };
G.prompt = (m, d) => { vn.print('prompt', String(m)); return d ?? null; };
G.open = () => null;
G.close = () => {};
G.focus = () => {};
G.blur = () => {};
G.print = () => {};
G.stop = () => {};
G.scrollTo = G.scroll = G.scrollBy = () => {};
G.postMessage = (data) => setTimeout(() => dispatch(G, new MessageEvent('message', { data, origin: ORIGIN, source: G })), 0);
G.getSelection = () => selection;
G.customElements = { _d: new Map(), define(n, c) { this._d.set(n, c); }, get(n) { return this._d.get(n); }, whenDefined: () => Promise.resolve(), upgrade() {} };
G.CSS = { supports: () => true, escape: cssEscape, registerProperty() {}, px: (n) => n + 'px' };
G.structuredClone = (v) => {
	const seen = new Map();
	const cl = (x) => {
		if (x === null || typeof x !== 'object') return x;
		if (seen.has(x)) return seen.get(x);
		let o;
		if (x instanceof Date) o = new Date(x.getTime());
		else if (x instanceof RegExp) o = new RegExp(x.source, x.flags);
		else if (ArrayBuffer.isView(x)) o = x.slice();
		else if (x instanceof ArrayBuffer) o = x.slice(0);
		else if (x instanceof Map) { o = new Map(); seen.set(x, o); for (const [k, val] of x) o.set(cl(k), cl(val)); return o; }
		else if (x instanceof Set) { o = new Set(); seen.set(x, o); for (const val of x) o.add(cl(val)); return o; }
		else if (x instanceof Blob) o = x.slice();
		else if (Array.isArray(x)) { o = []; seen.set(x, o); for (const val of x) o.push(cl(val)); return o; }
		else { o = {}; seen.set(x, o); for (const k of Object.keys(x)) o[k] = cl(x[k]); return o; }
		seen.set(x, o);
		return o;
	};
	return cl(v);
};
G.crypto = {
	getRandomValues(a) { const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); for (let i = 0; i < u.length; i++) u[i] = (Math.random() * 256) | 0; return a; },
	randomUUID() { const b = G.crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128; const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join(''); return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20); },
	subtle: undefined,
};
G.getComputedStyle = (el, pseudo) => {
	if (pseudo) return new Proxy({}, { get: (_, p) => (p === 'getPropertyValue' ? () => '' : '') });
	const get = (p) => {
		if (!el || el.nodeType !== 1) return '';
		const k = p.startsWith('--') ? p : kebab(p);
		if (k === 'width' || k === 'height') { const r = vn.rect(el._id); return (k === 'width' ? r[2] : r[3]) + 'px'; }
		const inl = vn.styleGet(el._id, k);
		if (inl && !/var\(/.test(inl)) return inl;
		const c = vn.computed(el._id, k);
		return c ?? inl ?? '';
	};
	return new Proxy({}, {
		get(_, p) {
			if (typeof p !== 'string') return undefined;
			if (p === 'getPropertyValue') return get;
			if (p === 'getPropertyPriority') return () => '';
			if (p === 'length') return 0;
			if (p === 'item') return () => '';
			if (p === 'cssText') return '';
			return get(p);
		},
	});
};
const mqParse = (q) => {
	const w = G.innerWidth, h = G.innerHeight;
	return String(q).split(',').some((part) => {
		const conds = part.match(/\(([^)]+)\)/g) || [];
		let ok = !/^\s*not\b/.test(part) && !/\bprint\b/.test(part);
		for (const c of conds) {
			const [k, v = ''] = c.slice(1, -1).split(':').map((s) => s.trim());
			const px = parseFloat(v) * (/em$/.test(v) ? 16 : 1);
			if (k === 'min-width') ok = ok && w >= px;
			else if (k === 'max-width') ok = ok && w <= px;
			else if (k === 'min-height') ok = ok && h >= px;
			else if (k === 'max-height') ok = ok && h <= px;
			else if (k === 'prefers-color-scheme') ok = ok && v === 'light';
			else if (k === 'prefers-reduced-motion') ok = ok && v === 'no-preference';
			else if (k === 'hover') ok = ok && v === 'hover';
			else if (k === 'pointer') ok = ok && v === 'fine';
			else if (k === 'orientation') ok = ok && v === (w >= h ? 'landscape' : 'portrait');
			else if (k === 'min-resolution' || k === '-webkit-min-device-pixel-ratio') ok = ok && G.devicePixelRatio >= parseFloat(v);
		}
		return ok;
	});
};
const mqls = [];
G.matchMedia = (q) => {
	const m = Object.assign(new EventTarget(), { media: String(q), onchange: null, addListener(fn) { this.addEventListener('change', fn); }, removeListener(fn) { this.removeEventListener('change', fn); } });
	m._last = mqParse(q);
	Object.defineProperty(m, 'matches', { get: () => mqParse(q) });
	mqls.push(m);
	return m;
};

// ---- ResizeObserver, IntersectionObserver
const resizeObservers = new Set();
class ResizeObserver {
	constructor(cb) { this._cb = cb; this._t = new Map(); }
	observe(el) { this._t.set(el, null); resizeObservers.add(this); resizeDirty = true; vn.wantRaf(); }
	unobserve(el) { this._t.delete(el); if (!this._t.size) resizeObservers.delete(this); }
	disconnect() { this._t.clear(); resizeObservers.delete(this); }
}
frameHooks.push(() => {
	if (!resizeDirty) return;
	resizeDirty = false;
	for (const ro of [...resizeObservers]) {
		const entries = [];
		for (const [el, last] of ro._t) {
			const r = vn.rect(el._id);
			const key = r[2] + 'x' + r[3];
			if (key === last) continue;
			ro._t.set(el, key);
			const rect = new DOMRect(0, 0, r[2], r[3]);
			const size = [{ inlineSize: r[2], blockSize: r[3] }];
			entries.push({ target: el, contentRect: rect, borderBoxSize: size, contentBoxSize: size, devicePixelContentBoxSize: size });
		}
		if (entries.length) { try { ro._cb(entries, ro); } catch (e) { report(e); } }
	}
});
class IntersectionObserver {
	constructor(cb, opts = {}) { this._cb = cb; this.root = opts.root || null; this.rootMargin = opts.rootMargin || '0px'; this.thresholds = [].concat(opts.threshold ?? 0); }
	observe(el) {
		setTimeout(() => {
			const r = el.getBoundingClientRect();
			try { this._cb([{ target: el, isIntersecting: true, intersectionRatio: 1, boundingClientRect: r, intersectionRect: r, rootBounds: null, time: vn.now() }], this); } catch (e) { report(e); }
		}, 0);
	}
	unobserve() {}
	disconnect() {}
	takeRecords() { return []; }
}
Object.assign(G, { ResizeObserver, IntersectionObserver });
G.BroadcastChannel = class BroadcastChannel extends EventTarget { constructor(n) { super(); this.name = n; } postMessage() {} close() {} };
defineOn(G.BroadcastChannel.prototype, ['message', 'messageerror']);
G.MessageChannel = class MessageChannel {
	constructor() {
		const mk = () => Object.assign(new EventTarget(), { onmessage: null, start() {}, close() {} });
		this.port1 = mk(); this.port2 = mk();
		this.port1.postMessage = (d) => setTimeout(() => dispatch(this.port2, new MessageEvent('message', { data: d })), 0);
		this.port2.postMessage = (d) => setTimeout(() => dispatch(this.port1, new MessageEvent('message', { data: d })), 0);
	}
};

// ---- storage
const makeStorage = (persist) => {
	let data = {};
	if (persist) { try { data = JSON.parse(vn.storageLoad() || '{}') || {}; } catch { data = {}; } }
	let saveTimer = 0;
	const save = () => { if (!persist || saveTimer) return; saveTimer = setTimeout(() => { saveTimer = 0; vn.storageSave(JSON.stringify(data)); }, 100); };
	const api = {
		getItem: (k) => (Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null),
		setItem: (k, v) => { data[String(k)] = String(v); save(); },
		removeItem: (k) => { delete data[k]; save(); },
		clear: () => { data = {}; save(); },
		key: (i) => Object.keys(data)[i] ?? null,
		get length() { return Object.keys(data).length; },
	};
	return new Proxy(api, {
		get(t, p) { if (p in t) return t[p]; return typeof p === 'string' ? api.getItem(p) ?? undefined : undefined; },
		set(t, p, v) { api.setItem(p, v); return true; },
		deleteProperty(t, p) { api.removeItem(p); return true; },
		ownKeys() { return Object.keys(data); },
		getOwnPropertyDescriptor(t, p) { return Object.prototype.hasOwnProperty.call(data, p) ? { value: data[p], enumerable: true, configurable: true, writable: true } : undefined; },
	});
};
G.localStorage = makeStorage(true);
G.sessionStorage = makeStorage(false);
G.indexedDB = undefined;

// ---- engine events -> DOM events
let buttons = 0, lastX = 0, lastY = 0, lastClick = { t: 0, x: 0, y: 0, n: 0, target: null };
const modsOf = (m) => ({ shiftKey: !!(m & 1), ctrlKey: !!(m & 2), altKey: !!(m & 4), metaKey: !!(m & 8) });
const BUTTON_BIT = [1, 2, 4];
// vibe-html uses GLFW button numbering (0=left, 1=right, 2=middle); DOM uses (0=left, 1=middle, 2=right).
const DOM_BUTTON = [0, 2, 1];
const mouseInit = (x, y, button, mods, extra) => Object.assign({ bubbles: true, cancelable: true, clientX: x, clientY: y, button, buttons }, modsOf(mods), extra);
const fire = (t, ev) => { ev.isTrusted = true; return dispatch(t, ev); };
function synthClick(el) {
	const ok = fire(el, new MouseEvent('click', mouseInit(lastX, lastY, 0, 0, { detail: 1 })));
	if (ok) clickDefault(el);
}
// default actions the engine leaves to the page: label activation and <details> toggling
function clickDefault(t) {
	for (let n = t; n && n.nodeType === 1; n = n.parentElement) {
		const tag = n.localName;
		if (tag === 'summary' && n.parentElement && n.parentElement.localName === 'details') { const d = n.parentElement; d.open = !d.open; return; }
		if (tag === 'label') {
			const c = n.control;
			if (c && c !== t && !c.contains(t)) {
				if (c.type === 'checkbox' || c.type === 'radio') { c.checked = c.type === 'radio' ? true : !c.checked; fire(c, new Event('input', { bubbles: true })); fire(c, new Event('change', { bubbles: true })); }
				else c.focus();
			}
			return;
		}
		if (tag === 'a' || tag === 'button' || tag === 'input' || tag === 'select' || tag === 'textarea') return;
	}
}
const pointerTypes = { mousedown: 'pointerdown', mouseup: 'pointerup', mousemove: 'pointermove', mouseover: 'pointerover', mouseout: 'pointerout', mouseenter: 'pointerenter', mouseleave: 'pointerleave' };
G.__vnEvent = (type, targetId, x, y, button, key, mods, value, checked, bubbles, keyName, code, repeat) => {
	let t = wrap(targetId);
	const doc = G.document;
	if (!t) t = type.startsWith('key') ? doc.activeElement || doc.body : doc;
	lastX = x; lastY = y;
	switch (type) {
		case 'mousedown':
		case 'mouseup':
		case 'mousemove': {
			if (type === 'mousedown') buttons |= BUTTON_BIT[button] || 0;
			if (type === 'mouseup') buttons &= ~(BUTTON_BIT[button] || 0);
			if (type === 'mousemove') buttons = key;
			const domBtn = DOM_BUTTON[button] ?? button;
			const tgt = captureEl && captureEl.isConnected ? captureEl : t;
			const pe = new PointerEvent(pointerTypes[type], mouseInit(x, y, type === 'mousemove' ? -1 : domBtn, mods, { pointerId: 1, isPrimary: true }));
			let ok = fire(tgt, pe);
			if (type === 'mouseup' && captureEl) { const c = captureEl; captureEl = null; fire(c, new PointerEvent('lostpointercapture', { bubbles: true, pointerId: 1 })); }
			const me = new MouseEvent(type, mouseInit(x, y, type === 'mousemove' ? 0 : domBtn, mods));
			if (!pe.defaultPrevented || type !== 'mousedown') ok = fire(tgt, me) && ok;
			else fire(tgt, me);
			return ok && !pe.defaultPrevented;
		}
		case 'mouseover':
		case 'mouseout':
		case 'mouseenter':
		case 'mouseleave': {
			const bub = type === 'mouseover' || type === 'mouseout';
			fire(t, new PointerEvent(pointerTypes[type], mouseInit(x, y, 0, mods, { bubbles: bub, cancelable: bub })));
			return fire(t, new MouseEvent(type, mouseInit(x, y, 0, mods, { bubbles: bub, cancelable: bub })));
		}
		case 'click': {
			const now = vn.now();
			const n = now - lastClick.t < 500 && Math.abs(x - lastClick.x) < 5 && Math.abs(y - lastClick.y) < 5 && lastClick.target === t ? lastClick.n + 1 : 1;
			lastClick = { t: now, x, y, n, target: t };
			const ok = fire(t, new MouseEvent('click', mouseInit(x, y, 0, mods, { detail: n })));
			if (ok) clickDefault(t);
			if (n === 2) fire(t, new MouseEvent('dblclick', mouseInit(x, y, 0, mods, { detail: 2 })));
			return ok;
		}
		case 'contextmenu':
			return fire(t, new MouseEvent('contextmenu', mouseInit(x, y, 2, mods)));
		case 'wheel':
			return fire(t, new WheelEvent('wheel', mouseInit(x, y, 0, mods, { deltaY: key, deltaMode: 0 })));
		case 'keydown':
		case 'keyup':
		case 'keypress': {
			const m = modsOf(mods);
			const init = Object.assign({ bubbles: true, cancelable: true, key: keyName, code, repeat }, m);
			const ok = fire(t, new KeyboardEvent(type, init));
			if (type === 'keydown' && ok && (m.ctrlKey || m.metaKey) && !m.altKey && (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement)) {
				const k = (keyName || '').toLowerCase();
				const editable = !t.readOnly && !t.disabled;
				if (k === 'a' || code === 'KeyA') {
					t.select();
					return false;
				}
				if (k === 'c' || code === 'KeyC') {
					const s = t.selectionStart, e = t.selectionEnd;
					if (e > s) vn.clipboardSet(t.value.slice(s, e));
					return false;
				}
				if ((k === 'x' || code === 'KeyX') && editable) {
					const s = t.selectionStart, e = t.selectionEnd;
					if (e > s) {
						t._undo = t._undo || [];
						t._undo.push({ v: t.value, s, e });
						t._redo = [];
						vn.clipboardSet(t.value.slice(s, e));
						t.value = t.value.slice(0, s) + t.value.slice(e);
						t.setSelectionRange(s, s);
						fire(t, new InputEvent('input', { bubbles: true, cancelable: false }));
					}
					return false;
				}
				if ((k === 'v' || code === 'KeyV') && editable) {
					const clip = vn.clipboardGet();
					if (typeof clip === 'string' && clip.length > 0) {
						const s = t.selectionStart, e = t.selectionEnd;
						t._undo = t._undo || [];
						t._undo.push({ v: t.value, s, e });
						t._redo = [];
						t.value = t.value.slice(0, s) + clip + t.value.slice(e);
						const pos = s + clip.length;
						t.setSelectionRange(pos, pos);
						fire(t, new InputEvent('input', { bubbles: true, cancelable: false }));
					}
					return false;
				}
				if ((k === 'z' || code === 'KeyZ') && editable) {
					if (m.shiftKey) {
						const next = t._redo && t._redo.pop();
						if (next) {
							t._undo = t._undo || [];
							t._undo.push({ v: t.value, s: t.selectionStart, e: t.selectionEnd });
							t.value = next.v;
							t.setSelectionRange(next.s, next.e);
							fire(t, new InputEvent('input', { bubbles: true, cancelable: false }));
						}
					} else {
						const prev = t._undo && t._undo.pop();
						if (prev) {
							t._redo = t._redo || [];
							t._redo.push({ v: t.value, s: t.selectionStart, e: t.selectionEnd });
							t.value = prev.v;
							t.setSelectionRange(prev.s, prev.e);
							fire(t, new InputEvent('input', { bubbles: true, cancelable: false }));
						}
					}
					return false;
				}
				if ((k === 'y' || code === 'KeyY') && editable) {
					const next = t._redo && t._redo.pop();
					if (next) {
						t._undo = t._undo || [];
						t._undo.push({ v: t.value, s: t.selectionStart, e: t.selectionEnd });
						t.value = next.v;
						t.setSelectionRange(next.s, next.e);
						fire(t, new InputEvent('input', { bubbles: true, cancelable: false }));
					}
					return false;
				}
			}
			return ok;
		}
		case 'focus':
		case 'blur': {
			fire(t, new FocusEvent(type, { bubbles: false }));
			fire(t, new FocusEvent(type === 'focus' ? 'focusin' : 'focusout', { bubbles: true }));
			return true;
		}
		case 'input':
			return fire(t, new InputEvent('input', { bubbles: true, cancelable: false }));
		case 'change':
			return fire(t, new Event('change', { bubbles: true }));
		default:
			return fire(t, new Event(type, { bubbles: !!bubbles, cancelable: true }));
	}
};

G.__vnState = (kind, a, b) => {
	const doc = G.document;
	switch (kind) {
		case 'loaded':
			G.__vnLoaded = true;
			fire(doc, new Event('readystatechange'));
			fire(doc, new Event('DOMContentLoaded', { bubbles: true }));
			fire(G, new Event('load'));
			break;
		case 'resize':
			resizeDirty = true;
			vn.wantRaf();
			fire(G, new UIEvent('resize'));
			for (const m of mqls) { const now = m.matches; if (now !== m._last) { m._last = now; const e = new Event('change'); e.matches = now; e.media = m.media; fire(m, e); if (m.onchange) m.onchange(e); } }
			break;
		case 'screen':
			fire(G, new UIEvent('resize'));
			break;
		case 'pointerlock':
			lockEl = a ? pendingLock : null;
			if (!a) pendingLock = null;
			fire(doc, new Event('pointerlockchange'));
			break;
		case 'fullscreen': {
			const el = a ? pendingFull : fullEl;
			fullEl = a ? pendingFull : null;
			if (!a) pendingFull = null;
			fire(el || doc, new Event('fullscreenchange', { bubbles: true }));
			break;
		}
		case 'mousedelta':
			if (lockEl) fire(lockEl, new MouseEvent('mousemove', mouseInit(lastX, lastY, 0, 0, { movementX: a, movementY: b })));
			break;
	}
};

const messageHandlers = new Map();
G.__vnMessage = (name, json) => {
	let data = json;
	try { data = JSON.parse(json); } catch {}
	const h = messageHandlers.get(name);
	if (h) { for (const fn of h) { try { fn(data); } catch (e) { report(e); } } }
	if (typeof G.vibeNative.onmessage === 'function') { try { G.vibeNative.onmessage(name, data); } catch (e) { report(e); } }
};

G.vibeNative = {
	version: 1,
	host: (name, arg = '') => vn.host(String(name), typeof arg === 'string' ? arg : JSON.stringify(arg)),
	emit: (name, data = '') => vn.emit(String(name), typeof data === 'string' ? data : JSON.stringify(data)),
	on(name, fn) { if (!messageHandlers.has(name)) messageHandlers.set(name, []); messageHandlers.get(name).push(fn); },
	onmessage: null,
	bindSurface(canvas, name) { vn.bindSurface(canvas._id, String(name)); },
	openView(id, x, y, w, h) { vn.view(0, String(id), x, y, w, h); },
	moveView(id, x, y, w, h) { vn.view(0, String(id), x, y, w, h); },
	closeView(id) { vn.view(1, String(id), 0, 0, 0, 0); },
	readFileSync(url) { const b = vn.readFile(String(url)); return b ? vn.utf8Decode(b) : null; },
	readBytesSync(url) { return vn.readFile(String(url)); },
};

// unhandled promise rejections are reported like browsers do (no host hook: a periodic check
// is not needed because rejections inside listeners are caught above)
delete G.__vn;
})();
