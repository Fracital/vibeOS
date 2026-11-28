// xfce4-panel e801d6e2, plugins/systray/sn-box.c, widget half.
// Copyright (c) 2012-2013 Andrzej Radecki <andrzejr@xfce.org>.
// Copyright (c) 2017 Viktor Odintsev <ninetls@xfce.org>. GPL-2.0-or-later.
import { GtkContainer, type GtkWidget } from '../../../../vgtk/index.ts';
import { SnBoxChildren, snBoxMeasureAndAllocate, type SnAllocation } from './sn-box.ts';
import { SnItemType, type SnConfig } from './sn-config.ts';
import type { SnButtonView } from './sn-button.view.ts';

export class SnBoxView extends GtkContainer {
	// in theory it's possible to have multiple items with same name
	readonly buttons = new SnBoxChildren<SnButtonView>();
	// hidden children counter
	private nHiddenChildren = 0;
	private nVisibleChildren = 0;
	private showHidden = false;

	// sn_box_init and sn_box_new; collect-known-items runs on the worker
	// model, items-list-changed arrives as a state update (listChanged)
	constructor(private readonly config: SnConfig, private readonly hasHiddenChanged: () => void) {
		super({visible: true, 'can-focus': true});
		this.element.style.position = 'relative';
	}

	// sn_box_get_property PROP_HAS_HIDDEN
	get hasHidden(): boolean { return this.nHiddenChildren > 0; }

	private setCounts(hidden: number, visible: number): void {
		this.nVisibleChildren = visible;
		if (this.nHiddenChildren !== hidden) {
			this.nHiddenChildren = hidden;
			this.hasHiddenChanged();
		}
	}

	listChanged(): void {
		let nHiddenChildren = 0, nVisibleChildren = 0;
		for (const name of this.config.getKnownItems(SnItemType.Default)) {
			for (const button of this.buttons.lookup(name)) {
				if (!this.config.isHidden(SnItemType.Default, button.getName() ?? '')) {
					button.setVisible(true);
					nVisibleChildren++;
				} else {
					button.setVisible(this.showHidden);
					nHiddenChildren++;
				}
			}
		}
		this.setCounts(nHiddenChildren, nVisibleChildren);
		this.queueResize();
	}

	addButton(child: SnButtonView): void {
		if (child.parent) return;
		this.buttons.add(child);
		this.add(child);
		this.queueResize();
	}

	removeButton(child: SnButtonView): void {
		// search the child
		if (this.buttons.remove(child)) {
			// unparent widget
			this.remove(child);
			// resize, so we update has-hidden
			this.queueResize();
		}
	}

	forall(callback: (child: GtkWidget) => void): void {
		this.buttons.forall(this.config, callback);
	}

	private measureAndAllocate(allocate: boolean, horizontal: boolean): number {
		const layout = snBoxMeasureAndAllocate(this.config, this.buttons, this.showHidden, button => {
			// gtk_widget_get_preferred_size: natural requisition
			button.setVisible(true);
			return {width: button.getPreferredWidth().natural, height: button.getPreferredHeight().natural};
		}, allocate, 0, 0, horizontal);
		for (const button of this.buttons.all()) button.setVisible(layout.shown.has(button));
		// allocations are relative to this box: vgtk children are placed in
		// their parent element, not in a shared GdkWindow
		if (allocate) for (const [button, rect] of layout.allocations) button.sizeAllocate(rect as SnAllocation);
		this.setCounts(layout.hidden, layout.visible);
		return layout.length;
	}

	override getPreferredWidth(): {minimum: number; natural: number} {
		if (this.config.getPanelOrientation() === 'horizontal') {
			const length = this.measureAndAllocate(false, true);
			return {minimum: length, natural: length};
		}
		const panelSize = this.config.getPanelSize();
		return {minimum: panelSize, natural: panelSize};
	}

	override getPreferredHeight(): {minimum: number; natural: number} {
		if (this.config.getPanelOrientation() === 'vertical') {
			const length = this.measureAndAllocate(false, false);
			return {minimum: length, natural: length};
		}
		const panelSize = this.config.getPanelSize();
		return {minimum: panelSize, natural: panelSize};
	}

	override sizeAllocate(allocation: SnAllocation): void {
		super.sizeAllocate(allocation);
		this.measureAndAllocate(true, this.config.getPanelOrientation() === 'horizontal');
	}

	removeItem(key: string): SnButtonView | undefined {
		for (const name of this.config.getKnownItems(SnItemType.Default)) {
			for (const button of this.buttons.lookup(name)) {
				if (button.getItem() === key) {
					this.removeButton(button);
					return button;
				}
			}
		}
		return undefined;
	}

	hasHiddenItems(): boolean {
		return this.nHiddenChildren > 0;
	}

	setShowHidden(showHidden: boolean): void {
		if (this.showHidden !== showHidden) {
			this.showHidden = showHidden;
			this.queueResize();
		}
	}

	get visibleChildren(): number { return this.nVisibleChildren; }
}
