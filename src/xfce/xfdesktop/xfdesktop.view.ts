// xfdesktop src/xfce-desktop.c, xfdesktop-icon-view.c,
// xfdesktop-cell-renderer-icon-label.c and menu.c, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// DOM/CSS replaces upstream custom Cairo icon drawing; vgtk supplies image,
// label, menu and dialog widgets. All file I/O remains in the shell worker.
import {
	GtkImage, GtkLabel, GtkMenu, GtkMenuItem, GtkImageMenuItem, GtkCheckMenuItem, GtkRadioMenuItem, GtkSeparator, GtkCheckButton, GtkRadioButton,
	GtkDialog, GtkBox, type ViewContext, type ViewProgram, type ProgramMessage, type CloneValue,
} from '../../vgtk/index.ts';
import type { ActionIntent, DesktopBackdrop, DesktopFrame, MenuCache, MenuItem } from './messages.ts';
import { XfdesktopIconViewHost, XfdesktopMonitorView, type XfdesktopIconViewDom, type XfdesktopIconViewDomOwner } from './xfdesktop-icon-view.view.ts';
import { promptName as promptEditableFileName, showEditableFileCreateDialog, type EditableFileCreateDialogHost } from './file-utils.view.ts';
import { XfceDesktopWindowView, xfceDesktopButtonPressHandled } from './xfce-desktop.view.ts';
import type { DesktopPlaceMessage, DesktopWindowMessage } from './xfce-desktop.ts';
import type { XfceDesktopEvent } from './xfce-desktop-handle.ts';
import { ICON_VIEW_MESSAGE, type IconViewToView, type IconViewToWorker } from './icon-view-messages.ts';
import { XfdesktopIconViewHolderView } from './xfdesktop-icon-view-holder.view.ts';
import type { IconViewHolderGeometry, IconViewHolderInit } from './xfdesktop-icon-view-holder.ts';
import type { GdkEventButton } from './xfdesktop-icon-view.ts';
import type { DesktopDialogRequest, DesktopMenuPopup, DesktopPromptRequest } from './xfdesktop-application.ts';
import { ARRANGE_ICONS_DIALOG } from './xfdesktop-icon-view-manager.ts';

function clone<T>(value: T): CloneValue {
	return value as unknown as CloneValue;
}

function installStyles(root: HTMLElement): HTMLStyleElement {
	const style = document.createElement('style');
	style.textContent = `
		.vgtk-xfdesktop {position:absolute;inset:0;overflow:hidden;user-select:none;touch-action:none}
		.vgtk-xfdesktop-monitor {position:absolute;overflow:hidden;outline:none}
		.vgtk-xfdesktop .g-XfdesktopIconView.view {position:absolute;overflow:visible;outline:none}
		/* GTK3 themes like Greybird and adw-gtk3 style XfdesktopIconView.view:active for selected
		   icon labels, which in browser DOM matches the full-screen icon view container on mousedown.
		   Keep the desktop container itself transparent across all interactive states. */
		.vgtk-xfdesktop .g-XfdesktopIconView.view:not(.label),
		.vgtk-xfdesktop .g-XfdesktopIconView.view:not(.label):active,
		.vgtk-xfdesktop .g-XfdesktopIconView.view:not(.label):focus,
		.vgtk-xfdesktop .g-XfdesktopIconView.view:not(.label):hover,
		.vgtk-xfdesktop .g-XfdesktopIconView.view:not(.label).selected {background:transparent!important;background-color:transparent!important;border-color:transparent!important;box-shadow:none!important}
		.vgtk-xfdesktop.theme-fallback .g-XfdesktopIconView.view {background-color:transparent}
		.vgtk-xfdesktop.theme-fallback .g-XfdesktopIconView.view.label {background-color:transparent;border-radius:3px;color:var(--xfdesktop-selected-fg,HighlightText);text-shadow:1px 1px 2px black}
		.vgtk-xfdesktop.theme-fallback .g-XfdesktopIconView.view.label.selected {background-color:var(--xfdesktop-selected-bg,Highlight)}
		.vgtk-xfdesktop.theme-fallback .g-XfdesktopIconView.view.label.selected.backdrop {background-color:color-mix(in srgb,var(--xfdesktop-selected-bg,Highlight) 50%,transparent)}
		.vgtk-xfdesktop .xfdesktop-cell {position:absolute;display:flex;flex-direction:column;align-items:center;justify-content:flex-start;box-sizing:border-box;outline:none;cursor:default}
		.vgtk-xfdesktop .xfdesktop-cell .g-image {object-fit:contain;flex:none;pointer-events:none}
		.vgtk-xfdesktop .xfdesktop-cell .g-label {max-width:100%;text-align:center;overflow:hidden;border-radius:4px;box-sizing:border-box;pointer-events:none}
		.vgtk-xfdesktop .xfdesktop-cell .g-label > span {white-space:normal;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2}
		.vgtk-xfdesktop .xfdesktop-cell.selected {z-index:1}
		.vgtk-xfdesktop .xfdesktop-cell.selected .g-label {background-color:Highlight;color:HighlightText}
		.vgtk-xfdesktop .rubberband {border:1px solid Highlight;background:color-mix(in srgb,Highlight 20%,transparent)}
		.vgtk-xfdesktop .xfdesktop-cell.selected .g-label > span {-webkit-line-clamp:unset}
		.vgtk-xfdesktop .xfdesktop-cell.single-click {cursor:pointer}
		.vgtk-xfdesktop-monitor.file-operation-busy, .vgtk-xfdesktop-monitor.file-operation-busy * {cursor:wait!important}
		.vgtk-xfdesktop .xfdesktop-cell.underline-hover:hover .g-label {text-decoration:underline}
		.vgtk-xfdesktop .xfdesktop-cell.cursor.keyboard-focus .g-label {outline:1px dotted currentColor;outline-offset:-1px}
		.vgtk-xfdesktop .rubberband {position:absolute;pointer-events:none;box-sizing:border-box;z-index:2}
		.vgtk-xfdesktop .drop-slot {position:absolute;pointer-events:none;box-sizing:border-box;z-index:2;outline:1px dashed currentColor}
	`;
	root.append(style);
	return style;
}

export class XfdesktopView implements ViewProgram {
	private readonly root = document.createElement('div');
	private readonly style: HTMLStyleElement;
	private readonly monitors = new Map<string, XfdesktopMonitorView>();
	private readonly windows = new Map<string, XfceDesktopWindowView>();
	private readonly holders = new Map<string, { view: XfdesktopIconViewHolderView; iconView: XfdesktopIconViewDom | null; geometry: IconViewHolderGeometry | null }>();
	private readonly iconViews: XfdesktopIconViewHost;
	private readonly mounts = new Map<string, () => void>();
	private readonly themeObserver: MutationObserver;
	private dialogUnmount?: () => void;
	private menu?: GtkMenu;
	private menuSerial?: number;
	private menuDeactivated?: () => void;
	private dialog?: GtkDialog;
	private readonly dialogs = new Set<number>();
	private themeKey?: string;
	private themeFallback?: boolean;
	private themeColors?: { foreground: string; background: string };
	private lastWheelSwitch = 0;
	menus?: MenuCache;

	constructor(private readonly context: ViewContext) {
		this.root.className = 'vgtk-xfdesktop';
		this.style = installStyles(this.root);
		this.iconViews = new XfdesktopIconViewHost(this.iconViewOwner());
		this.attachWorkspaceWheel(this.root);
		context.root.append(this.root);
		this.themeObserver = new MutationObserver(() => this.updateTheme());
		this.themeObserver.observe(document.head, { childList: true });
		this.updateTheme();
		context.send('desktop-ready');
	}

	send<T>(type: string, value: T): void {
		this.context.send(type, clone(value));
	}

	// xfdesktop-application.c xfdesktop_application_theme_changed: only
	// install the fallback styling (installStyles' theme-fallback rules, the
	// fallback_CSS) if the named GTK provider has no XfdesktopIconView rules.
	// The theme change is also each desktop window's style_updated.
	private updateTheme(forceApply = false): void {
		const provider = document.querySelector<HTMLStyleElement>('style[data-vgtk-theme]');
		// Other head changes are not a theme change; style_updated would
		// repaint every backdrop, and re-probing document.body forces layout.
		const themeKey = provider ? (provider.dataset.vgtkTheme ?? '') + ':' + (provider.textContent?.length ?? 0) : '';
		const changed = themeKey !== this.themeKey;
		if (!changed && !forceApply) return;
		if (changed) {
			const first = this.themeKey === undefined;
			this.themeKey = themeKey;
			this.themeFallback = !provider?.textContent?.includes('.g-XfdesktopIconView');
			this.themeColors = undefined;
			if (!first) for (const window of this.windows.values()) window.styleUpdated();
		}
		const fallback = this.themeFallback === true;
		const roots = [this.root, ...[...this.monitors.values()].map(view => view.element.parentElement).filter((root): root is HTMLElement => !!root)];
		for (const root of roots) root.classList.toggle('theme-fallback', fallback);
		if (!fallback) return;
		if (!this.themeColors) {
			const probe = document.createElement('div');
			probe.className = 'vgtk-theme';
			probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none';
			const selected = document.createElement('div');
			selected.className = 'view selected g-treeview';
			probe.append(selected);
			document.body.append(probe);
			const style = getComputedStyle(selected);
			this.themeColors = { foreground: style.color, background: style.backgroundColor };
			probe.remove();
		}
		const { foreground, background } = this.themeColors;
		for (const root of roots) {
			if (provider && foreground) root.style.setProperty('--xfdesktop-selected-fg', foreground);
			if (provider && background && background !== 'rgba(0, 0, 0, 0)') root.style.setProperty('--xfdesktop-selected-bg', background);
		}
	}

	private attachWorkspaceWheel(element: HTMLElement): void {
		element.addEventListener('wheel', (event: WheelEvent) => {
			if (this.menu || this.dialog || this.dialogs.size > 0) return;
			if (event.deltaY === 0 || event.ctrlKey || event.altKey || event.metaKey) return;
			const target = event.target;
			if (target instanceof Element && target.closest('.g-menu, .g-dialog, [role="menu"], [role="dialog"]')) return;
			const now = performance.now();
			event.stopPropagation();
			if (now - this.lastWheelSwitch < 120) return;
			this.lastWheelSwitch = now;
			window.dispatchEvent(new CustomEvent('vibeos:desktop-workspace-scroll', {
				detail: { direction: event.deltaY > 0 ? 1 : -1 },
			}));
		}, { passive: true });
	}

	private getMonitor(id: string): XfdesktopMonitorView {
		let monitor = this.monitors.get(id);
		if (!monitor) {
			monitor = new XfdesktopMonitorView(this, id);
			this.monitors.set(id, monitor);
			if (this.context.display) {
				const surface = document.createElement('div');
				surface.className = 'vgtk-xfdesktop vgtk-theme';
				surface.style.pointerEvents = 'none';
				monitor.element.style.pointerEvents = 'auto';
				surface.append(monitor.element);
				this.attachWorkspaceWheel(surface);
				this.mounts.set(id, this.context.display.mountDesktop(this.context.id + ':' + id, surface, id));
			} else this.root.append(monitor.element);
			// The XfceDesktop toplevel's events and placement, on the same element.
			this.windows.set(id, new XfceDesktopWindowView(monitor.element, id, (type, payload) => this.send(type, payload), { forwardButtons: true }));
			this.updateTheme(true);
		}
		return monitor;
	}

	private removeMonitor(id: string): void {
		this.holders.get(id)?.view.destroy();
		this.holders.delete(id);
		this.windows.get(id)?.dispose();
		this.windows.delete(id);
		this.monitors.get(id)?.dispose();
		this.mounts.get(id)?.();
		this.mounts.delete(id);
		this.monitors.delete(id);
	}

	// The XfceDesktop window around each icon view: GTK propagates a press
	// the icon view leaves to the toplevel, whose button-press-event handler
	// (xfce_desktop_button_press_event) runs in the worker.
	private iconViewOwner(): XfdesktopIconViewDomOwner {
		return {
			send: (message: IconViewToWorker) => this.send(ICON_VIEW_MESSAGE, message),
			propagateButtonPress: (monitorId: string, event: GdkEventButton) => {
				// gtk_propagate_event hands the parent the same GdkEvent, and
				// XfdesktopIconView has its own GdkWindow, so x and y stay
				// relative to the icon view, not to the desktop under the
				// panel: xfdesktop_icon_view_widget_coords_to_slot_coords in
				// get_context_menu reads them that way (a folder made from the
				// desktop menu landed one row low in the port).
				const desktopEvent: XfceDesktopEvent = {
					type: event.type, button: event.button, state: event.state,
					x: event.x, y: event.y, time: event.time,
				};
				this.send('desktop-event', { id: monitorId, event: desktopEvent });
				return xfceDesktopButtonPressHandled(desktopEvent);
			},
		};
	}

	// xfdesktop-icon-view-holder.c init_for_x11, the view half: the GtkFixed
	// in the desktop window, holding the newest icon view of that monitor.
	private iconViewHolderInit(init: IconViewHolderInit): void {
		this.getMonitor(init.desktopId);
		const window = this.windows.get(init.desktopId);
		if (!window) return;
		this.holders.get(init.desktopId)?.view.destroy();
		const iconView = this.iconViews.forMonitor(init.iconViewId).at(-1) ?? null;
		this.holders.set(init.desktopId, { view: new XfdesktopIconViewHolderView(window.element), iconView, geometry: null });
	}

	// update_x11_icon_view_geometry: the first allocation realizes the icon view.
	private iconViewHolderGeometry(geometry: IconViewHolderGeometry): void {
		const holder = this.holders.get(geometry.desktopId);
		if (!holder) return;
		holder.geometry = geometry;
		const iconView = holder.iconView;
		if (!iconView) return;
		const allocation = { x: geometry.x, y: geometry.y, width: geometry.width, height: geometry.height };
		if (iconView.element.parentElement !== holder.view.container) {
			holder.view.add(iconView.element);
			iconView.attach(holder.view.container, allocation);
		} else iconView.sizeAllocate(allocation);
	}

	receive(message: ProgramMessage): void {
		switch (message.type) {
			case ICON_VIEW_MESSAGE: this.iconViews.receive(message.payload as unknown as IconViewToView); break;
			case 'icon-view-holder-init': this.iconViewHolderInit(message.payload as unknown as IconViewHolderInit); break;
			case 'icon-view-holder-geometry': this.iconViewHolderGeometry(message.payload as unknown as IconViewHolderGeometry); break;
			case 'icon-view-holder-destroy': {
				const id = String(message.payload);
				this.holders.get(id)?.view.destroy();
				this.holders.delete(id);
				break;
			}
			case 'desktop-frames': {
				const frames = message.payload as unknown as DesktopFrame[];
				for (const frame of frames) {
					this.getMonitor(frame.monitor.id).update(frame);
					// The window icon style's frame view still pops its own menus.
					const window = this.windows.get(frame.monitor.id);
					if (window) window.options.forwardButtons = frame.iconStyle !== 1;
				}
				if (frames.length) this.send('desktop-ack', frames[0].revision);
				break;
			}
			case 'desktop-backdrop': {
				const payload = message.payload as unknown as DesktopBackdrop;
				this.getMonitor(payload.monitorId);
				this.windows.get(payload.monitorId)?.draw(payload);
				break;
			}
			case 'desktop-remove': this.removeMonitor(String(message.payload)); break;
			case 'desktop-window': {
				const window = message.payload as unknown as DesktopWindowMessage;
				this.getMonitor(window.id);
				this.windows.get(window.id)?.configure(window);
				break;
			}
			case 'desktop-place': {
				const place = message.payload as unknown as DesktopPlaceMessage;
				this.getMonitor(place.id);
				this.windows.get(place.id)?.place(place);
				break;
			}
			case 'desktop-backdrop-clear': this.windows.get(String(message.payload))?.drawWithoutMedia(); break;
			case 'desktop-backdrop-failed': this.windows.get(String(message.payload))?.backdropFailed(); break;
			// gtk_widget_reset_style: CSS applies to the children directly.
			case 'desktop-reset-style': break;
			case 'desktop-menu-popup': this.popupDesktopMenu(message.payload as unknown as DesktopMenuPopup); break;
			case 'desktop-menu-deactivate':
				// gtk_menu_shell_deactivate
				if (this.menu && this.menuSerial === Number(message.payload)) this.menu.popdown();
				break;
			// xfce_desktop_menu_destroy_idled: the menu was destroyed when hidden.
			case 'desktop-menu-destroy': break;
			case 'desktop-dialog': this.runDialog(message.payload as unknown as DesktopDialogRequest); break;
			case 'desktop-file-cursor': {
				const { monitorId, busy } = message.payload as unknown as { monitorId: string; busy: boolean };
				this.monitors.get(monitorId)?.element.classList.toggle('file-operation-busy', busy);
				break;
			}
			case 'desktop-menus': this.menus = message.payload as unknown as MenuCache; break;
			case 'desktop-popup': {
				const id = this.context.display?.activeMonitor() ?? [...this.monitors.keys()][0];
				this.monitors.get(id)?.popup(message.payload === 'windows' ? 'windows' : 'root');
				break;
			}
			case 'desktop-prompt-template': {
				const prompt = message.payload as unknown as DesktopPromptRequest;
				void showEditableFileCreateDialog(prompt.title, prompt.icon, prompt.prompt, prompt.prefill, this.dialogHost(), prompt.errorPrimaryText, prompt.errorIcon)
					.then(value => this.send('desktop-prompt-response', { token: prompt.token, value }));
				break;
			}
			case 'desktop-dialog-destroy': this.destroyDialog(Number(message.payload)); break;
			case 'desktop-confirm-workspace': {
				const { intent, title, primary, secondary } = message.payload as unknown as { intent: ActionIntent; title: string; primary: string; secondary?: string };
				this.confirmWorkspaceRemoval(title, primary, secondary, () => this.send('desktop-action', { ...intent, value: 'confirmed' }));
				break;
			}
			case 'desktop-error': this.showError(message.payload as string | { title: string; primary: string; secondary: string; icon?: string }); break;
		}
	}

	popup(items: MenuItem[], pointer: { clientX: number; clientY: number }, activate: (action: string) => void, deactivated?: () => void): void {
		// A new menu replaces the shown one; its owner hears the deactivate.
		const previous = this.menu;
		const previousDeactivated = this.menuDeactivated;
		this.menu = undefined;
		this.menuSerial = undefined;
		this.menuDeactivated = undefined;
		if (previous) {
			previous.destroy();
			previousDeactivated?.();
		}
		const create = (entries: MenuItem[]): GtkMenu => {
			const menu = new GtkMenu();
			menu.element.classList.add('vgtk-theme');
			let radioGroup: GtkRadioMenuItem | undefined;
			for (const entry of entries) {
				if (entry.kind === 'separator') {
					radioGroup = undefined;
					menu.append(new GtkSeparator({ visible: true }));
					continue;
				}
				const properties = { label: entry.mnemonic ?? entry.label ?? '', 'use-underline': entry.mnemonic !== undefined || entry.useUnderline === true, visible: true, sensitive: entry.sensitive !== false, src: entry.url, symbolic: entry.symbolic };
				const widget = entry.toggle === 'check' ? new GtkCheckMenuItem({ ...properties, active: entry.active === true })
					: entry.toggle === 'radio' ? new GtkRadioMenuItem({ ...properties, active: entry.active === true, group: radioGroup })
					: entry.url ? new GtkImageMenuItem(properties) : new GtkMenuItem(properties);
				if (widget instanceof GtkRadioMenuItem) radioGroup = widget;
				else radioGroup = undefined;
				const label = widget.getChild();
				if (label) {
					if (entry.bold) label.element.style.fontWeight = 'bold';
					if (entry.italic) label.element.style.fontStyle = 'italic';
					if (entry.center) { label.element.style.flex = '1'; label.element.style.textAlign = 'center'; }
				}
				if (entry.kind === 'submenu') widget.setSubmenu(create(entry.children ?? []));
				else widget.connect('activate', () => { if (entry.action) activate(entry.action); });
				menu.append(widget);
			}
			return menu;
		};
		const menu = create(items);
		menu.element.classList.add('vgtk-theme');
		this.menu = menu;
		this.menuDeactivated = deactivated;
		menu.connect('deactivate', () => queueMicrotask(() => {
			if (this.menu !== menu) return;
			this.menu = undefined;
			this.menuSerial = undefined;
			this.menuDeactivated = undefined;
			menu.destroy();
			deactivated?.();
		}));
		menu.popupAtPointer(pointer);
	}

	// The view half of do_menu_popup: xfce_gtk_menu_popup_until_mapped at the
	// event position, or the pointer when there was no button event.
	private popupDesktopMenu(popup: DesktopMenuPopup): void {
		const window = this.windows.get(popup.desktopId);
		if (!window || !popup.items.length) {
			this.send('desktop-menu-deactivated', popup.serial);
			return;
		}
		this.popup(popup.items, window.popupPoint(popup.x, popup.y),
			action => this.send('desktop-menu-activate', { serial: popup.serial, action, time: Math.trunc(performance.now()) }),
			() => this.send('desktop-menu-deactivated', popup.serial));
		this.menuSerial = popup.serial;
	}

	// xfdesktop-icon-view-manager.c xfdesktop_icon_view_manager_sort_icons,
	// the dialog: gtk_dialog_new_with_buttons (Arrange Icons, Cancel, OK), a
	// dialog-question image and a label with the "Do not ask me again"
	// check, default response ACCEPT, the OK button focused.
	private runDialog(request: DesktopDialogRequest): void {
		if (this.dialogs.has(request.serial)) return;
		if (request.kind === 'message') return this.runMessageDialog(request);
		if (request.kind === 'monitor-chooser') return this.runMonitorChooser(request);
		this.dialogs.add(request.serial);
		const spec = ARRANGE_ICONS_DIALOG;
		// gtk_dialog_new_with_buttons (..., NULL parent): gtk_dialog_init's
		// GTK_WIN_POS_CENTER_ON_PARENT has no parent to center on, so the
		// window manager places it (xfwm: top left of the workarea). The
		// transient host would otherwise center it on the desktop.
		const dialog = new GtkDialog({ title: spec.title, resizable: spec.resizable, 'icon-name': spec.windowIconName, 'window-position': 'none' });
		const buttons = new Map(spec.buttons.map(button => [button.response, dialog.addButton(button.label, button.response)]));

		const hbox = new GtkBox({ orientation: 'horizontal', spacing: spec.spacing, visible: true });
		dialog.getContentArea().add(hbox);

		// GTK_ICON_SIZE_DIALOG is 48 pixels.
		const image = new GtkImage({ src: request.icon, 'pixel-size': 48, valign: spec.imageValign, visible: true });
		hbox.packStart(image, false, false, 0);

		const vbox = new GtkBox({ orientation: 'vertical', spacing: spec.spacing, visible: true });
		hbox.packStart(vbox, true, true, 0);

		vbox.packStart(new GtkLabel({ label: spec.text, visible: true }), false, false, 0);

		const checkbox = new GtkCheckButton({ label: spec.checkboxMnemonic, 'use-underline': true, visible: true });
		vbox.packStart(checkbox, false, false, 0);

		dialog.setDefaultResponse(spec.defaultResponse);

		dialog.connect('response', (_dialog, response: number) => {
			if (!this.dialogs.has(request.serial)) return;
			this.dialogs.delete(request.serial);
			this.openDialogs.delete(request.serial);
			this.send('desktop-dialog-response', { serial: request.serial, response, doNotAskAgain: checkbox.getActive() });
			if (this.dialog === dialog) {
				this.dialog = undefined;
				this.dialogUnmount?.();
				this.dialogUnmount = undefined;
			}
			dialog.destroy();
		});
		this.openDialogs.set(request.serial, dialog);
		this.mountDialog(dialog);
		// remove focus outline on checkbox widget visible when sorting via
		// command line and putting the cursor over the checkbox
		buttons.get(spec.focusResponse)?.grabFocus();
	}

	private readonly openDialogs = new Map<number, GtkDialog>();

	private releaseDialog(dialog: GtkDialog): void {
		if (this.dialog !== dialog) return;
		this.dialog = undefined;
		this.dialogUnmount?.();
		this.dialogUnmount = undefined;
	}

	private dialogHost(): EditableFileCreateDialogHost {
		return {
			mountDialog: dialog => this.mountDialog(dialog),
			releaseDialog: dialog => this.releaseDialog(dialog),
			showError: error => this.showError(error),
		};
	}

	// gtk_widget_destroy of a dialog the worker still holds (no response).
	private destroyDialog(serial: number): void {
		const dialog = this.openDialogs.get(serial);
		this.dialogs.delete(serial);
		this.openDialogs.delete(serial);
		if (!dialog) return;
		this.releaseDialog(dialog);
		dialog.destroy();
	}

	private answerDialog(serial: number, dialog: GtkDialog, response: { response: number; selectMonitor?: boolean; selectedRow?: number | null }): void {
		if (!this.dialogs.has(serial)) return;
		this.dialogs.delete(serial);
		this.openDialogs.delete(serial);
		this.send('desktop-dialog-response', { serial, ...response });
		this.releaseDialog(dialog);
		dialog.destroy();
	}

	// libxfce4ui xfce_message_dialog: the icon, the primary text in bold
	// markup, the secondary text, the buttons in order (XFCE_BUTTON_TYPE_MIXED
	// with their icon), gtk_dialog_run answered with the response id.
	private runMessageDialog(request: Extract<DesktopDialogRequest, { kind: 'message' }>): void {
		this.dialogs.add(request.serial);
		const dialog = new GtkDialog({ title: request.title, modal: true, 'destroy-with-parent': true, resizable: false });
		const hbox = new GtkBox({ orientation: 'horizontal', spacing: 12, visible: true, 'margin-start': 12, 'margin-end': 12, 'margin-top': 12, 'margin-bottom': 12 });
		dialog.getContentArea().add(hbox);
		if (request.icon) hbox.packStart(new GtkImage({ src: request.icon, 'pixel-size': 48, valign: 'start', visible: true }), false, false, 0);
		const vbox = new GtkBox({ orientation: 'vertical', spacing: 6, visible: true });
		hbox.packStart(vbox, true, true, 0);
		const primary = new GtkLabel({ wrap: true, xalign: 0, visible: true });
		primary.setMarkup('<span weight="bold" size="large">' + request.primary + '</span>');
		vbox.packStart(primary, false, false, 0);
		if (request.secondary !== null) vbox.packStart(new GtkLabel({ label: request.secondary, wrap: true, xalign: 0, visible: true }), false, false, 0);
		for (const button of request.buttons) {
			const widget = dialog.addButton(button.label.replace(/_(.)/g, '$1'), button.response);
			if (button.icon) widget.element.prepend(new GtkImage({ src: button.icon, 'pixel-size': 16, visible: true }).element);
		}
		const last = request.buttons.at(-1);
		if (last) dialog.setDefaultResponse(last.response);
		dialog.connect('response', (_dialog, response: number) => this.answerDialog(request.serial, dialog, { response }));
		this.openDialogs.set(request.serial, dialog);
		this.mountDialog(dialog);
	}

	// xfdesktop-monitor-chooser-ui.glade as begin_create_icon_view fills it:
	// the question, the two radio buttons, the monitor list and the
	// always-auto-assign check, Apply as the accept response.
	private runMonitorChooser(request: Extract<DesktopDialogRequest, { kind: 'monitor-chooser' }>): void {
		this.dialogs.add(request.serial);
		const dialog = new GtkDialog({ title: request.title, modal: request.modal, 'icon-name': request.iconName });
		const box = new GtkBox({ orientation: 'vertical', spacing: 6, visible: true, 'margin-start': 12, 'margin-end': 12, 'margin-top': 12, 'margin-bottom': 12 });
		dialog.getContentArea().add(box);
		const question = new GtkLabel({ wrap: true, xalign: 0, visible: true });
		question.setMarkup(request.questionMarkup);
		box.packStart(question, false, false, 0);
		const auto = new GtkRadioButton({ label: request.radioAutoAssignLabel, visible: true });
		const select = new GtkRadioButton({ label: request.radioSelectMonitorLabel, group: auto, visible: true });
		select.setProperty('active', request.radioSelectMonitorActive);
		box.packStart(auto, false, false, 0);
		box.packStart(select, false, false, 0);
		const list = new GtkBox({ orientation: 'vertical', visible: true });
		list.element.setAttribute('role', 'listbox');
		list.element.setAttribute('aria-label', request.columnTitle);
		let selectedRow: number | null = null;
		const rows = request.rows.map((name, index) => {
			const row = new GtkLabel({ label: name, xalign: 0, visible: true });
			row.element.setAttribute('role', 'option');
			row.element.addEventListener('click', () => {
				selectedRow = index;
				rows.forEach((other, i) => { other.element.classList.toggle('selected', i === index); other.element.setAttribute('aria-selected', String(i === index)); });
			});
			list.packStart(row, false, false, 0);
			return row;
		});
		box.packStart(list, true, true, 0);
		const always = new GtkCheckButton({ label: request.chkAlwaysAutoAssignLabel, visible: true });
		box.packStart(always, false, false, 0);
		// g_object_bind_property (radio_auto_assign, "active", chk, "sensitive", SYNC_CREATE)
		const syncSensitive = () => always.setSensitive(auto.getActive());
		auto.connect('toggled', syncSensitive);
		syncSensitive();
		dialog.addButton(request.applyLabel, request.applyResponse);
		dialog.setDefaultResponse(request.applyResponse);
		dialog.connect('response', (_dialog, response: number) =>
			this.answerDialog(request.serial, dialog, { response, selectMonitor: select.getActive(), selectedRow }));
		this.openDialogs.set(request.serial, dialog);
		this.mountDialog(dialog);
	}

	private mountDialog(dialog: GtkDialog): void {
		// The replaced dialog answers GTK_RESPONSE_DELETE_EVENT, so a worker
		// waiting in gtk_dialog_run (Arrange Icons) is not left waiting.
		this.dialog?.response(-4);
		this.dialog?.destroy();
		this.dialog = undefined;
		this.dialogUnmount?.();
		this.dialogUnmount = undefined;
		this.dialog = dialog;
		const element = dialog.element;
		const transientContext: ViewContext & { mountTransient?(dialog: GtkDialog): () => void } = this.context;
		if (transientContext.mountTransient) {
			this.dialogUnmount = transientContext.mountTransient(dialog);
			dialog.present();
			return;
		}
		Object.assign(element.style, { position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%, -50%)', zIndex: '10002' });
		const monitor = this.context.display?.activeMonitor() ?? [...this.monitors.keys()][0];
		if (this.context.display && monitor) {
			element.classList.add('vgtk-theme');
			this.dialogUnmount = this.context.display.mountPopup(this.context.id + ':dialog', element, monitor);
		} else this.root.append(element);
		dialog.present();
	}

	// xfdesktop-file-utils.c show_editable_file_create_dialog, translated in
	// file-utils.view.ts; this window hosts it.
	promptName(title: string, prefill: string, onAccept: (value: string) => void, icon?: string): void {
		promptEditableFileName(title, prefill, onAccept, this.dialogHost(), icon);
	}

	// libxfce4windowingui remove_workspace: remove only on GTK_RESPONSE_ACCEPT.
	private confirmWorkspaceRemoval(title: string, primary: string, secondary: string | undefined, onAccept: () => void): void {
		const dialog = new GtkDialog({ title });
		const box = dialog.getContentArea();
		for (const edge of ['start', 'end', 'top', 'bottom']) box.setProperty('margin-' + edge, 8);
		const label = new GtkLabel({ label: primary, visible: true });
		label.element.style.fontWeight = 'bold';
		box.add(label);
		if (secondary !== undefined) box.add(new GtkLabel({ label: '\n' + secondary, visible: true }));
		dialog.addButton('Remove', -3);
		dialog.addButton('Cancel', -6);
		dialog.connect('response', (_, response) => {
			if (this.dialog === dialog) {
				this.dialog = undefined;
				this.dialogUnmount?.();
				this.dialogUnmount = undefined;
			}
			dialog.destroy();
			if (response === -3) onAccept();
		});
		this.mountDialog(dialog);
	}

	private showError(message: string | { title: string; primary: string; secondary: string; icon?: string }): void {
		const dialog = new GtkDialog({ title: typeof message === 'string' ? 'Desktop Error' : message.title, modal: true, 'default-width': 300 });
		if (typeof message === 'string') dialog.add(new GtkLabel({ label: message, wrap: true, visible: true }));
		else {
			const row = new GtkBox({ orientation: 'horizontal', spacing: 12, visible: true, 'margin-start': 12, 'margin-end': 12, 'margin-top': 12, 'margin-bottom': 12 });
			if (message.icon) row.packStart(new GtkImage({ src: message.icon, 'pixel-size': 48, visible: true }), false, false);
			const text = new GtkBox({ orientation: 'vertical', spacing: 6, visible: true });
			const primary = new GtkLabel({ label: message.primary, wrap: true, xalign: 0, visible: true });
			primary.element.style.fontWeight = 'bold';
			text.packStart(primary);
			text.packStart(new GtkLabel({ label: message.secondary, wrap: true, xalign: 0, visible: true }));
			row.packStart(text, true, true);
			dialog.add(row);
		}
		dialog.addButton('Close', -7);
		dialog.setDefaultResponse(-7);
		dialog.connect('response', () => {
			if (this.dialog === dialog) {
				this.dialog = undefined;
				this.dialogUnmount?.();
				this.dialogUnmount = undefined;
			}
			dialog.destroy();
		});
		this.mountDialog(dialog);
	}

	dispose(): void {
		this.menu?.destroy();
		this.dialog?.destroy();
		this.iconViews.dispose();
		for (const holder of this.holders.values()) holder.view.destroy();
		this.holders.clear();
		for (const window of this.windows.values()) window.dispose();
		this.windows.clear();
		for (const monitor of this.monitors.values()) monitor.dispose();
		this.monitors.clear();
		for (const unmount of this.mounts.values()) unmount();
		this.mounts.clear();
		this.dialogUnmount?.();
		this.dialogUnmount = undefined;
		this.themeObserver.disconnect();
		this.style.remove();
		this.root.remove();
	}
}

export function createView(context: ViewContext): ViewProgram {
	return new XfdesktopView(context);
}
