// xfce4-panel e801d6e2, plugins/applicationsmenu/applicationsmenu.c.
import { GtkToggleButton, GtkBox, GtkImage, GtkLabel, GtkMenu, GtkMenuItem, GtkImageMenuItem, GtkSeparator, type MenuAnchor } from '../../../../vgtk/index.ts';
import type { ApplicationsMenuNode } from './applicationsmenu.ts';

export class ApplicationsMenuView extends GtkToggleButton {
	private readonly menu = new GtkMenu();
	private readonly popup: (pointer?:{clientX:number;clientY:number})=>void;
	constructor(options: { title: string; showTitle: boolean; iconName: string; iconUrl: string; iconSize: number; mode: number; nodes: ApplicationsMenuNode[]; widgetAnchor: MenuAnchor; menuAnchor: MenuAnchor }, activate: (id: string) => void, blockAutohide: (block: boolean) => void) {
		super({ visible: true, relief: 'none', name: 'applicationmenu-button', 'tooltip-text': 'Applications' });
		this.addCssClass('panel-convenience-button');
		const box = new GtkBox({ visible: true, orientation: options.mode === 0 ? 'horizontal' : 'vertical', spacing: 2 });
		box.packStart(new GtkImage({ visible: true, 'icon-name': options.iconName, src: options.iconUrl, 'pixel-size': options.iconSize }), !options.showTitle, !options.showTitle);
		box.packStart(new GtkLabel({ visible: options.showTitle, label: options.title, angle: options.mode === 1 ? 270 : 0 }));
		this.add(box);
		const populate = (menu: GtkMenu, nodes: ApplicationsMenuNode[]) => {
			for (const node of nodes) {
				if (node.kind === 'separator') {
					menu.append(new GtkSeparator({ visible: true }));
					continue;
				}
				const item = node.icon ? new GtkImageMenuItem({ visible: true, label: node.kind === 'menu' ? node.name : node.label, src: node.icon }) : new GtkMenuItem({ visible: true, label: node.kind === 'menu' ? node.name : node.label });
				if (node.kind === 'menu') {
					const child = new GtkMenu();
					populate(child, node.children);
					item.setSubmenu(child);
				} else {
					item.setProperty('tooltip-text', node.tooltip);
					item.connect('activate', () => activate(node.id));
				}
				menu.append(item);
			}
		};
		populate(this.menu, options.nodes);
		this.popup = (pointer) => {
			if (this.menu.getProperty<boolean>('visible')) return;
			this.setActiveInternal(true);
			blockAutohide(true);
			if(pointer)this.menu.popupAtPointer(pointer,this);
			else this.menu.popupAtWidget(this, options.widgetAnchor, options.menuAnchor);
		};
		this.setDefaultHandler('clicked', () => {}, 'first');
		this.connect('clicked', () => this.popup());
		this.connect('button-press-event', (_, event: PointerEvent) => {
			if (event.button !== 0 || event.ctrlKey) return false;
			this.popup();
			return true;
		});
		this.connect('key-press-event', (_, event: KeyboardEvent) => {
			if (event.key !== 'Enter' && event.key !== ' ') return false;
			this.popup();
			return true;
		});
		this.menu.connect('deactivate', () => {
			this.setActiveInternal(false);
			blockAutohide(false);
		});
	}
	remotePopup(pointer?:{clientX:number;clientY:number}):void{this.popup(pointer);}
	override destroy(): void {
		this.menu.popdown();
		this.menu.destroy();
		super.destroy();
	}
}
