// xfce4-panel e801d6e2, plugins/systray/sn-util.c.
// Copyright (c) 2017 Viktor Odintsev <ninetls@xfce.org>. GPL-2.0-or-later.
// SnObject carries the GObject signal, notify and weak reference semantics
// the worker side status notifier objects depend on.
type Handler = (...args: never[]) => unknown;
type WeakNotify = (data: unknown, whereTheObjectWas: SnObject) => void;

// meson.build: -Ddbusmenu=disabled in build-xfce-panel-wasm.sh, so the wasm
// panel compiles every #ifdef HAVE_DBUSMENU block out. The JS port keeps
// both paths and defaults to the wasm value.
export const HAVE_DBUSMENU = false;
// -Dx11=disabled: WINDOWING_IS_X11 () is FALSE on the Broadway target.
export const WINDOWING_IS_X11 = false;

export class SnObject {
	private readonly handlers = new Map<number, {signal: string; callback: Handler}>();
	private readonly weakRefs: {notify: WeakNotify; data: unknown}[] = [];
	private nextHandler = 1;
	private finalized = false;

	connect(signal: string, callback: Handler): number {
		const id = this.nextHandler++;
		this.handlers.set(id, {signal, callback});
		return id;
	}

	disconnect(id: number): void {
		this.handlers.delete(id);
	}

	// g_signal_emit: handlers connected during the emission are not run,
	// handlers disconnected during the emission are skipped. A handler on
	// "notify" also receives every "notify::<property>" emission.
	emit(signal: string, ...args: unknown[]): void {
		const detail = signal.indexOf('::');
		const base = detail < 0 ? signal : signal.slice(0, detail);
		for (const [id, handler] of [...this.handlers]) {
			if (this.finalized) return;
			if (!this.handlers.has(id)) continue;
			if (handler.signal === signal || (detail >= 0 && handler.signal === base))
				(handler.callback as (...args: unknown[]) => unknown)(...args);
		}
	}

	notify(property: string): void {
		this.emit('notify::' + property, property);
	}

	weakRef(notify: WeakNotify, data: unknown): void {
		this.weakRefs.push({notify, data});
	}

	weakUnref(notify: WeakNotify, data: unknown): void {
		const index = this.weakRefs.findIndex(ref => ref.notify === notify && ref.data === data);
		if (index >= 0) this.weakRefs.splice(index, 1);
	}

	get isFinalized(): boolean {
		return this.finalized;
	}

	// the last g_object_unref: g_object_real_dispose notifies the weak
	// references before the class finalize runs.
	unref(): void {
		if (this.finalized) return;
		for (const ref of this.weakRefs.splice(0)) ref.notify(ref.data, this);
		this.finalized = true;
		this.finalize();
		this.handlers.clear();
	}

	protected finalize(): void {}
}

interface WeakHandler {
	instance: SnObject;
	data: SnObject;
	handler: number;
}

function snWeakHandlerDestroyData(data: unknown, _whereTheObjectWas: SnObject): void {
	const weakHandler = data as WeakHandler;
	weakHandler.instance.disconnect(weakHandler.handler);
	weakHandler.instance.weakUnref(snWeakHandlerDestroyInstance, weakHandler);
}

function snWeakHandlerDestroyInstance(data: unknown, _whereTheObjectWas: SnObject): void {
	const weakHandler = data as WeakHandler;
	weakHandler.data.weakUnref(snWeakHandlerDestroyData, weakHandler);
}

function snSignalConnectWeakInternal(instance: SnObject, detailedSignal: string, cHandler: Handler, data: SnObject): number {
	const handler = instance.connect(detailedSignal, cHandler);
	if (handler !== 0 && instance !== data) {
		const weakHandler: WeakHandler = {instance, data, handler};
		data.weakRef(snWeakHandlerDestroyData, weakHandler);
		instance.weakRef(snWeakHandlerDestroyInstance, weakHandler);
	}
	return handler;
}

export function snSignalConnectWeak(instance: SnObject, detailedSignal: string, cHandler: Handler, data: SnObject): number {
	return snSignalConnectWeakInternal(instance, detailedSignal, cHandler, data);
}

// G_CONNECT_SWAPPED only reorders the C callback arguments; the closures
// passed here already capture their receiver.
export function snSignalConnectWeakSwapped(instance: SnObject, detailedSignal: string, cHandler: Handler, data: SnObject): number {
	return snSignalConnectWeakInternal(instance, detailedSignal, cHandler, data);
}

// gtk_container_foreach visits hidden children too, so a menu whose
// items are all invisible still counts as having children.
export function snContainerHasChildren(widget: {children: readonly unknown[]} | null | undefined): boolean {
	let hasChildren = false;
	if (widget != null) for (let i = 0; i < widget.children.length; i++) hasChildren = true;
	return hasChildren;
}
