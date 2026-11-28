// xfce4-panel e801d6e2, plugins/systray/sn-box.c, model half.
// Copyright (c) 2012-2013 Andrzej Radecki <andrzejr@xfce.org>.
// Copyright (c) 2017 Viktor Odintsev <ninetls@xfce.org>. GPL-2.0-or-later.
// The child table and its known-items ordering are shared by the worker
// model (SnBoxModel) and the view (SnBoxView); the layout pass is pure.
import { SnItemType, type SnConfig } from './sn-config.ts';
import { snSignalConnectWeakSwapped, SnObject } from './sn-util.ts';

export interface SnBoxChild { getName(): string | null }
export interface SnRequisition { width: number; height: number }
export interface SnAllocation { x: number; y: number; width: number; height: number }

// in theory it's possible to have multiple items with same name
export class SnBoxChildren<T extends SnBoxChild> {
	private readonly table = new Map<string, T[]>();

	// sn_box_add: g_list_prepend into the list for this name
	add(child: T): void {
		const name = child.getName() ?? '';
		this.table.set(name, [child, ...(this.table.get(name) ?? [])]);
	}

	// sn_box_remove
	remove(child: T): boolean {
		const name = child.getName() ?? '';
		const list = this.table.get(name) ?? [];
		const index = list.indexOf(child);
		if (index < 0) return false;
		this.table.set(name, list.filter(c => c !== child));
		return true;
	}

	lookup(name: string): readonly T[] {
		return this.table.get(name) ?? [];
	}

	// sn_box_forall: only children whose name is a known item are visited
	forall(config: SnConfig, callback: (child: T) => void): void {
		for (const name of config.getKnownItems(SnItemType.Default))
			for (const child of this.lookup(name)) callback(child);
	}

	// gtk_container_foreach over every parented child
	all(): T[] {
		return [...this.table.values()].flat();
	}
}

// the worker side of the SnBox container
export class SnBoxModel<T extends SnBoxChild & {getItem(): unknown}> extends SnObject {
	readonly children = new SnBoxChildren<T>();
	constructor(readonly config: SnConfig) {
		super();
		snSignalConnectWeakSwapped(config, 'collect-known-items', (result: Set<string>) => this.collectKnownItems(result), this);
		snSignalConnectWeakSwapped(config, 'items-list-changed', () => this.emit('list-changed'), this);
	}

	private collectKnownItems(result: Set<string>): void {
		for (const child of this.children.all()) snBoxCollectKnownItemsCallback(child, result);
	}

	add(child: T): void {
		this.children.add(child);
		this.emit('list-changed');
	}

	remove(child: T): void {
		if (this.children.remove(child)) this.emit('list-changed');
	}

	forall(callback: (child: T) => void): void {
		this.children.forall(this.config, callback);
	}

	removeItem(item: unknown): T | undefined {
		for (const name of this.config.getKnownItems(SnItemType.Default)) {
			for (const child of this.children.lookup(name)) {
				if (child.getItem() === item) {
					this.remove(child);
					return child;
				}
			}
		}
		return undefined;
	}
}

function snBoxCollectKnownItemsCallback(child: SnBoxChild, table: Set<string>): void {
	const name = child.getName();
	if (name !== null) table.add(name);
}

export interface SnBoxLayout<T> {
	length: number;
	hidden: number;
	visible: number;
	shown: Set<T>;
	allocations: Map<T, SnAllocation>;
}

// sn_box_measure_and_allocate
export function snBoxMeasureAndAllocate<T extends SnBoxChild>(config: SnConfig, children: SnBoxChildren<T>, showHidden: boolean,
	requisition: (child: T) => SnRequisition, allocate: boolean, x0: number, y0: number, horizontal: boolean): SnBoxLayout<T> {
	const panelSize = config.getPanelSize();
	const configNrows = config.getNrows();
	const iconSize = config.getIconSize();
	const singleRow = config.getSingleRow();
	const squareIcons = config.getSquareIcons();
	let nrows: number, hxSize: number, hySize: number;
	if (squareIcons) {
		nrows = singleRow ? 1 : Math.max(1, configNrows);
		hxSize = hySize = Math.trunc(panelSize / nrows);
	} else {
		hxSize = Math.max(1, Math.min(iconSize, panelSize));
		nrows = singleRow ? 1 : Math.max(1, Math.trunc(panelSize / hxSize));
		hySize = Math.trunc(panelSize / nrows);
	}
	let totalLength = 0, columnLength = 0, row = 0;
	let nHiddenChildren = 0, nVisibleChildren = 0;
	const shown = new Set<T>();
	const allocations = new Map<T, SnAllocation>();
	for (const name of config.getKnownItems(SnItemType.Default)) {
		for (const button of children.lookup(name)) {
			if (config.isHidden(SnItemType.Default, button.getName() ?? '')) {
				nHiddenChildren++;
				if (!showHidden) continue;
			}
			shown.add(button);
			nVisibleChildren++;
			const childReq = requisition(button);
			const rectChild = childReq.width > childReq.height;
			let itemLength: number, singleHorizontal: boolean;
			if (horizontal) {
				if (squareIcons && (!rectChild || (configNrows >= 2 && !singleRow))) itemLength = hxSize;
				else itemLength = Math.max(hxSize, childReq.width);
				columnLength = Math.max(columnLength, itemLength);
				singleHorizontal = false;
			} else {
				columnLength = hxSize;
				singleHorizontal = rectChild;
				if (squareIcons) itemLength = singleHorizontal ? panelSize : hySize;
				else itemLength = Math.max(Math.min(panelSize, childReq.width), hySize);
			}
			if (singleHorizontal) {
				if (row > 0) totalLength += hxSize;
				// will become 0 later and take the full length
				row = -1;
			}
			if (allocate) {
				if (horizontal) allocations.set(button, {x: x0 + totalLength, y: y0 + row * hySize, width: itemLength, height: hySize});
				else allocations.set(button, {x: x0 + (singleHorizontal ? 0 : row * hySize), y: y0 + totalLength, width: itemLength, height: hxSize});
			}
			row = (row + 1) % nrows;
			if (row === 0) {
				totalLength += columnLength;
				columnLength = 0;
			}
		}
	}
	totalLength += columnLength;
	return {length: totalLength, hidden: nHiddenChildren, visible: nVisibleChildren, shown, allocations};
}
