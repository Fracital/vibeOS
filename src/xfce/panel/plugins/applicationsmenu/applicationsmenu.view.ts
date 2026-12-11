// xfce4-panel e801d6e2, plugins/applicationsmenu/applicationsmenu.c.
// Copyright (C) 2010 Nick Schermer <nick@xfce.org>. GPL-2.0-or-later.
// The toggle button of applications_menu_plugin_init, the layout of
// applications_menu_plugin_size_changed and _mode_changed, and the popup of
// applications_menu_plugin_menu and _menu_popdown.
import { GtkToggleButton, GtkBox, GtkImage, GtkLabel, GtkMenu, GtkMenuItem, GtkImageMenuItem, GtkSeparator, type MenuAnchor } from '../../../../vgtk/index.ts';
import type { ApplicationsMenuNode, ApplicationsMenuState } from './applicationsmenu.ts';

export interface ApplicationsMenuViewOptions {
	state: ApplicationsMenuState;
	// xfce_panel_plugin_get_size and _get_mode
	size: number;
	mode: number;
	widgetAnchor: MenuAnchor;
	menuAnchor: MenuAnchor;
}

// the deskbar test of applications_menu_plugin_size_changed: the label sits
// beside the icon when its minimum width fits
export function applicationsMenuOrientation(mode: number, showTitle: boolean, labelWidth: number, size: number, iconSize: number, borderThickness: number): 'horizontal' | 'vertical' {
	let orientation: 'horizontal' | 'vertical' = mode === 0 ? 'horizontal' : 'vertical';
	if (showTitle && mode === 2 && labelWidth <= size - iconSize - 2 - borderThickness) orientation = 'horizontal';
	return orientation;
}

const APPS_MENU_CACHE_KEY = 'vibeos.appsmenu.nodes.v6';

// Session-scoped blob: URLs become invalid after a page reload; strip them
// before persisting and when reading older cached entries from localStorage.
export function stripBlobIcons(nodes: ApplicationsMenuNode[]): ApplicationsMenuNode[] {
	return nodes.map(node => {
		if (node.kind === 'separator') return node;
		const icon = typeof node.icon === 'string' && !node.icon.startsWith('blob:') ? node.icon : '';
		if (node.kind === 'menu') {
			return { ...node, icon, children: stripBlobIcons(node.children) };
		}
		return { ...node, icon };
	});
}

function loadCachedMenuNodes(): ApplicationsMenuNode[] {
	try {
		const raw = localStorage.getItem(APPS_MENU_CACHE_KEY);
		if (!raw) return [];
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? stripBlobIcons(parsed as ApplicationsMenuNode[]) : [];
	} catch {
		return [];
	}
}

function saveCachedMenuNodes(nodes: ApplicationsMenuNode[]): void {
	if (!nodes.length) return;
	try {
		// Strip session-scoped blob: URLs so reloads do not fetch dead object URLs.
		const serialized = JSON.stringify(stripBlobIcons(nodes));
		if (serialized.length < 512_000) {
			localStorage.setItem(APPS_MENU_CACHE_KEY, serialized);
		}
	} catch {
		// Ignore quota errors in private/restricted contexts.
	}
}

export class ApplicationsMenuView extends GtkToggleButton {
	private readonly menu = new GtkMenu();
	private readonly box: GtkBox;
	private readonly image: GtkImage;
	private readonly label: GtkLabel;
	private readonly activateMenu: (id: string) => void;
	private menuPopulated = false;
	private populatedNodesJson = '';
	private needsRepopulate = false;
	private shown = false;

	constructor(private readonly options: ApplicationsMenuViewOptions, activate: (id: string) => void, private readonly blockAutohide: (block: boolean) => void) {
		const state = options.state;
		super({ visible: true, relief: 'none', name: 'applicationmenu-button', 'tooltip-text': state.tooltip });
		this.activateMenu = activate;
		this.addCssClass('panel-convenience-button');
		this.addCssClass('panel-applicationsmenu-button');
		this.box = new GtkBox({ visible: true, orientation: 'horizontal', spacing: 4 });
		this.add(this.box);
		this.image = new GtkImage({ visible: true, src: state.icon, 'pixel-size': state.iconSize });
		this.box.packStart(this.image, !state.showButtonTitle, !state.showButtonTitle);
		// applications_menu_plugin_mode_changed: rotated in a vertical panel
		this.label = new GtkLabel({ visible: state.showButtonTitle, 'no-show-all': !state.showButtonTitle, label: state.title, angle: options.mode === 1 ? 270 : 0 });
		this.box.packStart(this.label, false, false);
		this.sizeChanged();
		// the toggle state is driven by the menu only, never by a click
		this.setDefaultHandler('clicked', () => {}, 'first');
		this.connect('button-press-event', (_, event: PointerEvent) => {
			if (event.button !== 0 || event.ctrlKey) return false;
			this.popup(false);
			return true;
		});
		this.menu.connect('deactivate', () => this.menuPopdown());
	}

	// applications_menu_plugin_size_changed: orientation only, the worker
	// already picked the icon at the plugin icon size
	sizeChanged(): void {
		const state = this.options.state;
		let labelWidth = 0, border = 0;
		if (state.showButtonTitle && this.options.mode === 2) {
			try { labelWidth = this.label.getPreferredWidth().minimum; } catch { labelWidth = 0; }
			const style = this.element.isConnected ? getComputedStyle(this.element) : undefined;
			if (style) {
				const px = (name: string) => Number.parseFloat(style.getPropertyValue(name)) || 0;
				border = Math.max(px('padding-left') + px('padding-right') + px('border-left-width') + px('border-right-width'),
					px('padding-top') + px('padding-bottom') + px('border-top-width') + px('border-bottom-width'));
			}
		}
		this.box.setProperty('orientation', applicationsMenuOrientation(this.options.mode, state.showButtonTitle, labelWidth, this.options.size, state.iconSize, border));
	}

	// garcon_gtk_menu: one item per entry, submenus for directories
	private populate(menu: GtkMenu, nodes: ApplicationsMenuNode[], activate: (id: string) => void): void {
		for (const node of nodes) {
			if (node.kind === 'separator') {
				menu.append(new GtkSeparator({ visible: true }));
				continue;
			}
			const label = node.kind === 'menu' ? node.name : node.label;
			const item = node.icon
				? new GtkImageMenuItem({ visible: true, label, src: node.icon, ...(node.symbolic ? { symbolic: true } : {}) })
				: new GtkMenuItem({ visible: true, label });
			if (node.kind === 'menu') {
				const child = new GtkMenu();
				this.populate(child, node.children, activate);
				item.setSubmenu(child);
			} else {
				if (node.tooltip) item.setProperty('tooltip-text', node.tooltip);
				item.connect('activate', () => activate(node.id));
			}
			menu.append(item);
		}
	}

	// applications_menu_plugin_menu: at the button the toggle goes active
	// and xfce_panel_plugin_popup_menu blocks autohide; at the pointer it
	// does neither
	private popup(atPointer: boolean, pointer?: { clientX: number; clientY: number }): void {
		if (this.menu.getProperty<boolean>('visible')) return;
		if (!this.menuPopulated || this.needsRepopulate) {
			if (this.menuPopulated) this.clearMenuChildren();
			this.menuPopulated = true;
			this.needsRepopulate = false;
			let nodes = this.options.state.nodes;
			if (!nodes.length) {
				nodes = loadCachedMenuNodes();
			}
			if (nodes.length) {
				this.populate(this.menu, nodes, this.activateMenu);
				this.populatedNodesJson = JSON.stringify(nodes);
			} else {
				this.menu.append(new GtkMenuItem({ visible: true, label: 'Loading applications...', sensitive: false }));
				this.populatedNodesJson = '';
			}
		}
		this.shown = !atPointer;
		if (atPointer && pointer) {
			this.menu.popupAtPointer(pointer, this);
			return;
		}
		this.setActiveInternal(true);
		this.blockAutohide(true);
		this.menu.popupAtWidget(this, this.options.widgetAnchor, this.options.menuAnchor);
	}

	// applications_menu_plugin_menu_popdown
	// Do not destroy menu items here when needsRepopulate is set: GtkMenuItem.activate()
	// deactivates the menu chain before emitting 'activate', so synchronous child.destroy()
	// disconnects the clicked item's handler and drops the launch. Pending repopulation runs
	// on the next popup() or non-visible update().
	private menuPopdown(): void {
		this.setActiveInternal(false);
		if (this.shown) this.blockAutohide(false);
		this.shown = false;
	}

	private clearMenuChildren(): void {
		for (const child of this.menu.getChildren()) {
			this.menu.remove(child);
			child.destroy();
		}
	}

	// Update menu state when background garcon population completes or settings change.
	update(state: ApplicationsMenuState): void {
		if (state.nodes.length) {
			saveCachedMenuNodes(state.nodes);
		} else if (this.options.state.nodes.length) {
			state = { ...state, nodes: this.options.state.nodes };
		}
		this.options.state = state;
		this.image.setProperty('src', state.icon);
		this.image.setProperty('pixel-size', state.iconSize);
		this.label.setProperty('label', state.title);
		this.label.setProperty('visible', state.showButtonTitle);
		this.box.setChildPacking(this.image, !state.showButtonTitle, !state.showButtonTitle);
		this.sizeChanged();
		this.setProperty('tooltip-text', state.tooltip);
		if (this.menuPopulated) {
			const nextNodesJson = state.nodes.length ? JSON.stringify(state.nodes) : '';
			if (nextNodesJson === this.populatedNodesJson) {
				this.needsRepopulate = false;
				return;
			}
			if (this.menu.getProperty<boolean>('visible')) {
				// Avoid tearing down an actively open menu and its submenus mid-hover.
				// Only replace immediately when showing the initial loading placeholder.
				if (this.populatedNodesJson !== '') {
					this.needsRepopulate = true;
					return;
				}
				this.clearMenuChildren();
				if (state.nodes.length) {
					this.populate(this.menu, state.nodes, this.activateMenu);
					this.populatedNodesJson = nextNodesJson;
				} else {
					this.menu.append(new GtkMenuItem({ visible: true, label: 'Loading applications...', sensitive: false }));
					this.populatedNodesJson = '';
				}
				this.menu.reposition();
			} else {
				this.clearMenuChildren();
				this.menuPopulated = false;
				this.populatedNodesJson = '';
				this.needsRepopulate = false;
			}
		}
	}

	// the widget half of applications_menu_plugin_remote_event: an active
	// button means a menu is already shown
	remotePopup(pointer?: { clientX: number; clientY: number }): void {
		if (this.getActive() || this.menu.getProperty<boolean>('visible')) return;
		this.popup(pointer !== undefined, pointer);
	}

	override destroy(): void {
		this.menu.popdown();
		this.menu.destroy();
		super.destroy();
	}
}
