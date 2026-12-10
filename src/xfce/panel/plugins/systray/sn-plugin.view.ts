// xfce4-panel e801d6e2, plugins/systray/sn-plugin.c, widget half.
// Copyright (c) 2017 Viktor Odintsev <ninetls@xfce.org>. GPL-2.0-or-later.
// plugin->box with the StatusNotifier box and the arrow button. The XEmbed
// systray box (ENABLE_X11) is not built for Broadway.
import { GtkContainer, GtkToggleButton, type GtkMenu, type GtkWidget, type MenuAnchor } from '../../../../vgtk/index.ts';
import type { PanelProperties } from '../../panel-application.ts';
import { SnBoxView } from './sn-box.view.ts';
import { SnButtonView, type SnButtonHost } from './sn-button.view.ts';
import { SnConfig, type SnOrientation } from './sn-config.ts';
import type { SnState } from './sn-plugin.ts';

export interface SnPopupHost {
	widgetAnchor: MenuAnchor;
	menuAnchor: MenuAnchor;
	freeze(): void;
	thaw(): void;
	themeScope?: string;
}

type ArrowType = 'left' | 'right' | 'up' | 'down';
const arrowGlyphs: Record<ArrowType, string> = {left: '◂', right: '▸', up: '▴', down: '▾'};

// box spacing of gtk_box_new (GTK_ORIENTATION_HORIZONTAL, 1)
const boxSpacing = 1;

export class SnPluginView extends GtkContainer {
	readonly config: SnConfig;
	readonly snBox: SnBoxView;
	readonly button: GtkToggleButton;
	private readonly externalHost: HTMLDivElement;
	private readonly onExternalChanged: () => void;
	private readonly buttons = new Map<number, SnButtonView>();
	private readonly host: SnButtonHost;
	private hasHiddenSystrayItems = false;
	private hasHiddenSnItems = false;
	state: SnState | undefined;

	// sn_plugin_construct (widget half), size_changed and mode_changed
	constructor(properties: PanelProperties, size: number, nrows: number, iconSize: number, private readonly mode: number,
		private readonly send: (event: string, value: string) => void, private readonly changed: () => void, popup?: SnPopupHost) {
		super({visible: true}, 'box');
		this.element.style.position = 'relative';
		this.config = new SnConfig();
		this.config.bindProperties(properties);
		const panelOrientation: SnOrientation = mode === 0 ? 'horizontal' : 'vertical';
		this.config.setOrientation(panelOrientation, mode === 1 ? 'vertical' : 'horizontal');
		this.config.setSize(size, nrows, iconSize);
		this.host = {
			send: (event, value) => this.send(event, value),
			popupMenu: (menu: GtkMenu, widget: GtkWidget) => {
				popup?.freeze();
				const thaw = menu.connect('deactivate', () => {
					menu.disconnect(thaw);
					popup?.thaw();
				});
				menu.popupAtWidget(widget, popup?.widgetAnchor ?? 'south-west', popup?.menuAnchor ?? 'north-west');
			},
			themeScope: popup?.themeScope,
		};
		// Add statusnotifier box
		this.snBox = new SnBoxView(this.config, () => this.snboxHasHiddenCb());
		this.add(this.snBox);
		// Host container for Electron / in-process StatusNotifier tray items (e.g. Vesktop)
		this.externalHost = this.element.ownerDocument.createElement('div');
		this.externalHost.className = 'vo-xfce-systray-external';
		this.externalHost.setAttribute('data-xfce-systray', 'true');
		this.externalHost.setAttribute('role', 'group');
		this.externalHost.setAttribute('aria-label', 'Status tray items');
		this.externalHost.style.position = 'absolute';
		this.externalHost.style.display = 'inline-flex';
		this.externalHost.style.alignItems = 'center';
		this.externalHost.style.justifyContent = 'center';
		this.externalHost.style.gap = '2px';
		this.externalHost.style.padding = '0 2px';
		this.externalHost.style.boxSizing = 'border-box';
		this.element.appendChild(this.externalHost);
		this.onExternalChanged = () => {
			queueMicrotask(() => this.changed());
		};
		if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
			window.addEventListener('vibeos:systray-changed', this.onExternalChanged);
		}
		// Systray arrow button
		this.button = new GtkToggleButton({visible: false, relief: 'none', label: arrowGlyphs.right});
		this.button.addCssClass('panel-arrow-button');
		this.button.connect('toggled', () => this.buttonToggled());
		this.add(this.button);
		this.setArrowType(this.horizontal ? 'right' : 'down');
	}

	private get horizontal(): boolean { return this.mode === 0; }

	private setArrowType(type: ArrowType): void {
		this.button.setLabel(arrowGlyphs[type]);
	}

	private updateButtonVisibility(): void {
		const visible = this.hasHiddenSystrayItems || this.hasHiddenSnItems;
		if (visible !== this.button.getProperty('visible')) {
			this.button.setVisible(visible);
			queueMicrotask(() => this.changed());
		}
	}

	private snboxHasHiddenCb(): void {
		this.hasHiddenSnItems = this.snBox.hasHiddenItems();
		this.updateButtonVisibility();
	}

	private buttonToggled(): void {
		const showHidden = this.button.getActive();
		this.snBox.setShowHidden(showHidden);
		if (this.horizontal) this.setArrowType(showHidden ? 'left' : 'right');
		else this.setArrowType(showHidden ? 'up' : 'down');
		this.changed();
	}

	// sn_plugin_item_added / sn_plugin_item_removed as seen from the view:
	// the worker state lists the buttons of its box
	update(state: SnState): boolean {
		const prev = this.state;
		this.state = state;
		let layoutChanged = !prev;
		if (!prev || prev.known.join('\n') !== state.known.join('\n')) {
			this.config.setProperty('known-items', state.known);
			layoutChanged = true;
		}
		if (!prev || prev.hidden.join('\n') !== state.hidden.join('\n')) {
			this.config.setProperty('hidden-items', state.hidden);
			layoutChanged = true;
		}
		const ids = new Set(state.buttons.map(button => button.id));
		for (const [id, button] of [...this.buttons]) {
			if (ids.has(id)) continue;
			this.snBox.removeButton(button);
			button.destroy();
			this.buttons.delete(id);
			layoutChanged = true;
		}
		// sn_box_add prepends; adding the newest last keeps the worker order
		for (const buttonState of [...state.buttons].reverse()) {
			const existing = this.buttons.get(buttonState.id);
			if (existing) existing.update(buttonState);
			else {
				const button = new SnButtonView(buttonState, this.config, this.host);
				this.buttons.set(buttonState.id, button);
				this.snBox.addButton(button);
				layoutChanged = true;
			}
		}
		if (layoutChanged) this.snBox.listChanged();
		return layoutChanged;
	}

	private arrowLength(): number {
		if (!this.button.getProperty('visible')) return 0;
		return boxSpacing + (this.horizontal ? this.button.getPreferredWidth().natural : this.button.getPreferredHeight().natural);
	}

	private externalLength(): number {
		const count = this.externalHost.childElementCount;
		if (count <= 0) return 0;
		return count * 24 + 4;
	}

	override getPreferredWidth(): {minimum: number; natural: number} {
		const box = this.snBox.getPreferredWidth();
		if (this.horizontal) {
			const ext = this.externalLength();
			const length = box.natural + ext + this.arrowLength();
			return {minimum: length, natural: length};
		}
		return box;
	}

	override getPreferredHeight(): {minimum: number; natural: number} {
		const box = this.snBox.getPreferredHeight();
		if (!this.horizontal) {
			const ext = this.externalLength();
			const length = box.natural + ext + this.arrowLength();
			return {minimum: length, natural: length};
		}
		return box;
	}

	// gtk_box allocation: the expanding sn box takes what the arrow leaves
	override sizeAllocate(rect: {x: number; y: number; width: number; height: number}): void {
		super.sizeAllocate(rect);
		const arrow = this.arrowLength();
		const ext = this.externalLength();
		const along = this.horizontal ? rect.width : rect.height;
		const boxLength = Math.max(0, along - arrow - ext);
		if (this.horizontal) this.snBox.sizeAllocate({x: 0, y: 0, width: boxLength, height: rect.height});
		else this.snBox.sizeAllocate({x: 0, y: 0, width: rect.width, height: boxLength});
		if (ext > 0) {
			this.externalHost.style.display = 'inline-flex';
			this.externalHost.style.flexDirection = this.horizontal ? 'row' : 'column';
			if (this.horizontal) {
				this.externalHost.style.left = `${boxLength}px`;
				this.externalHost.style.top = '0px';
				this.externalHost.style.width = `${ext}px`;
				this.externalHost.style.height = `${rect.height}px`;
			} else {
				this.externalHost.style.left = '0px';
				this.externalHost.style.top = `${boxLength}px`;
				this.externalHost.style.width = `${rect.width}px`;
				this.externalHost.style.height = `${ext}px`;
			}
		} else {
			this.externalHost.style.display = 'none';
		}
		if (arrow) {
			const length = arrow - boxSpacing;
			if (this.horizontal) this.button.sizeAllocate({x: boxLength + ext + boxSpacing, y: 0, width: length, height: rect.height});
			else this.button.sizeAllocate({x: 0, y: boxLength + ext + boxSpacing, width: rect.width, height: length});
		}
	}

	override destroy(): void {
		if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
			window.removeEventListener('vibeos:systray-changed', this.onExternalChanged);
		}
		for (const button of this.buttons.values()) button.destroy();
		this.buttons.clear();
		super.destroy();
	}
}
