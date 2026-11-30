// xfdesktop src/xfdesktop-icon-view.c, 37729c47: the view half's wiring.
// SPDX-License-Identifier: GPL-2.0-or-later
// XfdesktopIconViewRemote owns one view-side XfdesktopIconView, applies the
// proxy's messages to it, mirrors its state back and forwards its signals.
// GTK runs a widget's drag-motion and drag-drop user handlers before the
// class handler and stops at the first true; here the worker's handlers
// answer first (drag-reply) and the widget's class handler runs only when
// none handled the signal. DOM-free: the DOM view supplies the backend and
// the drag contexts.
import { XfdesktopIconView, type IconViewDragContext, type IconViewSelectionData, type XfdesktopIconViewBackend, type IconViewTooltip } from './xfdesktop-icon-view.ts';
import { XfdesktopIconViewListModel } from './icon-view-support.ts';
import type { IconViewDragOp, IconViewDragSignal, IconViewMirrorState, IconViewToView, IconViewToWorker, IconViewSignalName } from './icon-view-messages.ts';

const remotes = new Map<string, XfdesktopIconViewRemote>();

export interface XfdesktopIconViewRemoteOptions {
	id: string;
	monitorId: string;
	backend: XfdesktopIconViewBackend;
	send(message: IconViewToWorker): void;
}

export class XfdesktopIconViewRemote {
	readonly id: string;
	readonly monitorId: string;
	readonly view: XfdesktopIconView;
	private model: XfdesktopIconViewListModel | null = null;
	private readonly post: (message: IconViewToWorker) => void;
	private revision = 0;
	private lastState = '';
	private serial = 0;
	private readonly pending = new Map<number, (handled: boolean, ops: IconViewDragOp[]) => void>();
	private readonly dragContexts = new Map<number, IconViewDragContext>();
	private readonly sourceData = new Map<number, (data: Record<string, string | null>) => void>();
	private disposed = false;
	private readonly tooltipQueries = new Map<number, (tooltip: IconViewTooltip | null) => void>();

	constructor(options: XfdesktopIconViewRemoteOptions, properties: Record<string, unknown> = {}) {
		this.id = options.id;
		this.monitorId = options.monitorId;
		this.post = options.send;
		this.view = new XfdesktopIconView({ backend: options.backend, id: options.id, properties });
		remotes.set(this.id, this);
		const forward = (name: IconViewSignalName) => this.view.connect(name, (_view, ...args: unknown[]) => {
			this.signal(name, name === 'icon-moved' ? [(args[0] as XfdesktopIconView).id, ...args.slice(1)] : args);
			return undefined;
		});
		for (const name of ['icon-selection-changed', 'icon-activated', 'icon-moved', 'start-grid-resize', 'end-grid-resize'] as const) forward(name);

	}

	static lookup(id: string): XfdesktopIconViewRemote | undefined {
		return remotes.get(id);
	}

	private send(message: IconViewToWorker): void {
		if (!this.disposed) this.post(message);
	}

	/** The state the proxy's getters answer from. */
	snapshot(): IconViewMirrorState {
		const view = this.view;
		return {
			revision: this.revision, nrows: view.nrows, ncols: view.ncols, xmargin: view.xmargin, ymargin: view.ymargin,
			xspacing: view.xspacing, yspacing: view.yspacing, slotSize: view.slotSize, gravity: view.gravity,
			selectionMode: view.getSelectionMode(),
			items: view.items.flatMap(item => item.ref === null ? [] : [{ key: item.ref, row: item.row, col: item.col, placed: item.placed }]),
			selected: view.getSelectedItems(),
			cursor: view.getCursor(),
			style: {
				cellSpacing: view.cellSpacing, cellPadding: view.slotPadding, cellTextWidthProportion: view.cellTextWidthProportion,
				labelRadius: view.labelRadius, tooltipSize: view.tooltipIconSizeStyle,
			},
		};
	}

	/** Sends the state when it changed since the last send. */
	flushState(): void {
		const state = this.snapshot();
		const text = JSON.stringify({ ...state, revision: 0 });
		if (text === this.lastState) return;
		this.lastState = text;
		state.revision = ++this.revision;
		this.send({ kind: 'state', id: this.id, state });
	}

	private signal(name: IconViewSignalName, args: unknown[]): void {
		// Handlers in the worker read the state the signal was emitted in.
		this.flushState();
		this.send({ kind: 'signal', id: this.id, name, args });
	}

	/** Applies one proxy message for this widget. */
	receive(message: IconViewToView): void {
		switch (message.kind) {
			case 'set-property':
				this.view.setProperty(message.name, message.value);
				break;
			case 'set-model':
				this.model = message.rows === null ? null : new XfdesktopIconViewListModel(message.rows);
				this.view.setModel(this.model);
				break;
			case 'row-inserted': this.model?.insert(message.index, message.row); break;
			case 'row-changed': this.model?.change(message.index, message.row); break;
			case 'row-deleted': this.model?.delete(message.index); break;
			case 'call': this.call(message.call); break;
			case 'tooltip-reply': {
				this.tooltipQueries.get(message.serial)?.(message.tooltip);
				break;
			}
			case 'drag-reply': {
				const resolve = this.pending.get(message.serial);
				this.pending.delete(message.serial);
				resolve?.(message.handled, message.ops);
				break;
			}
			case 'drag-op': {
				const context = this.dragContexts.get(message.dragId);
				if (context) this.applyOps(context, [message.op]);
				break;
			}
			case 'drag-source-data': {
				const resolve = this.sourceData.get(message.serial);
				this.sourceData.delete(message.serial);
				resolve?.(message.data);
				break;
			}
			case 'destroy':
				this.dispose();
				return;
			case 'new':
				return;
		}
		this.flushState();
	}

	private call(call: Extract<IconViewToView, { kind: 'call' }>['call']): void {
		const view = this.view;
		switch (call.method) {
			case 'setSelectionMode': view.setSelectionMode(call.mode); break;
			case 'selectItem': view.selectItem(call.key); break;
			case 'unselectItem': view.unselectItem(call.key); break;
			case 'selectAll': view.selectAll(); break;
			case 'unselectAll': view.unselectAll(); break;
			case 'toggleCursor': view.toggleCursor(); break;
			case 'setItemSensitive': view.setItemSensitive(call.key, call.sensitive); break;
			case 'sortIcons': view.sortIcons(call.sortType); break;
			case 'drawHighlight': view.drawHighlight(call.row, call.col); break;
			case 'unsetHighlight': view.unsetHighlight(); break;
			case 'enableDragSource': view.enableDragSource(call.startButtonMask, call.targets, call.actions); break;
			case 'enableDragDest': view.enableDragDest(call.targets, call.actions); break;
			case 'unsetDragSource': view.unsetDragSource(); break;
			case 'unsetDragDest': view.unsetDragDest(); break;
			case 'gtkDragDestUnset': view.gtkDragDestUnset(); break;
			case 'setTooltipIconSizeXfconf': view.xfconfTooltipIconSizeChanged(call.value); break;
		}
	}

	/** The signal's worker reply precedes the model-column fallback. */
	async queryTooltip(x: number, y: number, keyboard: boolean): Promise<IconViewTooltip | null> {
		const view = this.view;
		const key = view.itemUnderPointer?.ref;
		if (this.disposed || !key || !view.model || view.definitelyDragging || !view.showTooltips) return null;
		const serial = ++this.serial;
		this.flushState();
		const tooltip = await new Promise<IconViewTooltip | null>(resolve => {
			const finish = (value: IconViewTooltip | null) => {
				clearTimeout(timer);
				this.tooltipQueries.delete(serial);
				resolve(value);
			};
			const timer = setTimeout(() => finish(null), 1000);
			this.tooltipQueries.set(serial, finish);
			this.send({ kind: 'tooltip-query', id: this.id, serial, key, x, y, keyboard });
		});
		if (this.disposed || view.itemUnderPointer?.ref !== key || view.definitelyDragging || !view.showTooltips) return null;
		return tooltip ?? view.showTooltip(x, y, keyboard);
	}

	private dragToWorker(signal: IconViewDragSignal, context: IconViewDragContext, x: number, y: number, time: number,
		extra: Partial<Extract<IconViewToWorker, { kind: 'drag' }>> = {}): Promise<{ handled: boolean; ops: IconViewDragOp[] }> {
		const serial = ++this.serial;
		this.dragContexts.set(context.data.dragId, context);
		this.flushState();
		return new Promise(resolve => {
			this.pending.set(serial, (handled, ops) => resolve({ handled, ops }));
			this.send({ kind: 'drag', id: this.id, serial, signal, context: { ...context.data }, x, y, time, ...extra });
		});
	}

	private applyOps(context: IconViewDragContext, ops: readonly IconViewDragOp[]): void {
		for (const op of ops) {
			if (op.op === 'status') context.status(op.action, op.time);
			else if (op.op === 'finish') {
				context.finish(op.success, op.del, op.time);
				this.dragContexts.delete(context.data.dragId);
			}
			else context.getData(this.view, op.target, op.time);
		}
	}

	/** GtkWidget drag-motion: worker handlers, then the class handler. */
	async dragMotion(context: IconViewDragContext, x: number, y: number, time: number): Promise<boolean> {
		const reply = await this.dragToWorker('drag-motion', context, x, y, time);
		this.applyOps(context, reply.ops);
		const handled = reply.handled || this.view.dragMotion(context, x, y, time);
		this.flushState();
		return handled;
	}

	/** GtkWidget drag-drop: worker handlers, then the class handler. */
	async dragDrop(context: IconViewDragContext, x: number, y: number, time: number): Promise<boolean> {
		const reply = await this.dragToWorker('drag-drop', context, x, y, time);
		this.applyOps(context, reply.ops);
		const handled = reply.handled || this.view.dragDrop(context, x, y, time);
		this.flushState();
		return handled;
	}

	/** GtkWidget drag-leave: worker handlers, then the class handler. */
	async dragLeave(context: IconViewDragContext, time: number): Promise<void> {
		const reply = await this.dragToWorker('drag-leave', context, 0, 0, time);
		this.applyOps(context, reply.ops);
		this.view.dragLeave(context, time);
		this.dragContexts.delete(context.data.dragId);
		this.flushState();
	}

	/** GtkWidget drag-data-received: worker handlers, then the class handler. */
	async dragDataReceived(context: IconViewDragContext, x: number, y: number, data: IconViewSelectionData, info: number, time: number): Promise<void> {
		const iconList = data.iconList
			? { sourceIconViewId: data.iconList.sourceIconView.id, draggedIcons: data.iconList.draggedIcons.map(icon => icon.iter) }
			: undefined;
		const reply = await this.dragToWorker('drag-data-received', context, x, y, time, {
			selection: { target: data.target, data: data.data ?? null, iconList }, info,
		});
		this.applyOps(context, reply.ops);
		this.view.dragDataReceived(context, x, y, data, info, time);
		this.flushState();
	}

	/**
	 * drag-data-get for the source's foreign targets, asked when a drag may
	 * start: the browser wants the data inside dragstart.
	 */
	requestSourceData(context: IconViewDragContext, targets: readonly string[], time: number): Promise<Record<string, string | null>> {
		const serial = ++this.serial;
		this.flushState();
		return new Promise(resolve => {
			this.sourceData.set(serial, resolve);
			this.send({ kind: 'drag', id: this.id, serial, signal: 'drag-data-get', context: { ...context.data }, x: 0, y: 0, time, targets: [...targets] });
		});
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		remotes.delete(this.id);
		this.pending.clear();
		this.dragContexts.clear();
		this.sourceData.clear();
		for (const finish of this.tooltipQueries.values()) finish(null);
		this.view.dispose();
	}
}
