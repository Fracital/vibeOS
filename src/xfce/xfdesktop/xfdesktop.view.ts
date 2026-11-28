// xfdesktop src/xfce-desktop.c, xfdesktop-icon-view.c,
// xfdesktop-cell-renderer-icon-label.c and menu.c, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// DOM/CSS replaces upstream custom Cairo icon drawing; vgtk supplies image,
// label, menu and dialog widgets. All file I/O remains in the shell worker.
import {
	GtkImage, GtkLabel, GtkMenu, GtkMenuItem, GtkImageMenuItem, GtkSeparator,
	GtkDialog, GtkEntry, GtkBox, type ViewContext, type ViewProgram, type ProgramMessage, type CloneValue,
} from '../../vgtk/index.ts';
import type { ActionIntent, DesktopBackdrop, DesktopFrame, MenuCache, MenuItem } from './messages.ts';
import { XfdesktopMonitorView } from './xfdesktop-icon-view.view.ts';
import { checkFilename } from './filename-input.ts';

function clone<T>(value: T): CloneValue {
	return value as unknown as CloneValue;
}

function installStyles(root: HTMLElement): HTMLStyleElement {
	const style = document.createElement('style');
	style.textContent = `
		.vgtk-xfdesktop {position:absolute;inset:0;overflow:hidden;user-select:none;touch-action:none}
		.vgtk-xfdesktop-monitor {position:absolute;overflow:hidden;outline:none}
		.vgtk-xfdesktop .g-XfdesktopIconView.view {position:absolute;overflow:visible;outline:none}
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
	private readonly mounts = new Map<string, () => void>();
	private readonly themeObserver: MutationObserver;
	private dialogUnmount?: () => void;
	private menu?: GtkMenu;
	private dialog?: GtkDialog;
	menus?: MenuCache;

	constructor(private readonly context: ViewContext) {
		this.root.className = 'vgtk-xfdesktop';
		this.style = installStyles(this.root);
		context.root.append(this.root);
		this.themeObserver = new MutationObserver(() => this.updateTheme());
		this.themeObserver.observe(document.head, { childList: true });
		this.updateTheme();
		context.send('desktop-ready');
	}

	send<T>(type: string, value: T): void {
		this.context.send(type, clone(value));
	}

	// xfdesktop_application_theme_changed: only install fallback styling if
	// the current named GTK provider has no XfdesktopIconView rules.
	private updateTheme(): void {
		const provider = document.querySelector<HTMLStyleElement>('style[data-vgtk-theme]');
		const fallback = !provider?.textContent?.includes('.g-XfdesktopIconView');
		const roots = [this.root, ...[...this.monitors.values()].map(view => view.element.parentElement).filter((root): root is HTMLElement => !!root)];
		for (const root of roots) root.classList.toggle('theme-fallback', fallback);
		if (!fallback) return;
		const probe = document.createElement('div');
		probe.className = 'vgtk-theme';
		probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none';
		const selected = document.createElement('div');
		selected.className = 'view selected g-treeview';
		probe.append(selected);
		document.body.append(probe);
		const style = getComputedStyle(selected);
		const foreground = style.color;
		const background = style.backgroundColor;
		probe.remove();
		for (const root of roots) {
			if (provider && foreground) root.style.setProperty('--xfdesktop-selected-fg', foreground);
			if (provider && background && background !== 'rgba(0, 0, 0, 0)') root.style.setProperty('--xfdesktop-selected-bg', background);
		}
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
				this.mounts.set(id, this.context.display.mountDesktop(this.context.id + ':' + id, surface, id));
			} else this.root.append(monitor.element);
			this.updateTheme();
		}
		return monitor;
	}

	receive(message: ProgramMessage): void {
		switch (message.type) {
			case 'desktop-frames': {
				const frames = message.payload as unknown as DesktopFrame[];
				for (const frame of frames) this.getMonitor(frame.monitor.id).update(frame);
				if (frames.length) this.send('desktop-ack', frames[0].revision);
				break;
			}
			case 'desktop-backdrop': {
				const payload = message.payload as unknown as DesktopBackdrop;
				const monitor = this.getMonitor(payload.monitorId);
				monitor.setBackdrop(payload);
				break;
			}
			case 'desktop-remove': {
				const id = String(message.payload);
				this.monitors.get(id)?.dispose();
				this.mounts.get(id)?.();
				this.mounts.delete(id);
				this.monitors.delete(id);
				break;
			}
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
				const { intent, name, title, icon } = message.payload as unknown as { intent: ActionIntent; name: string; title: string; icon?: string };
				this.promptName(title, name, value => this.send('desktop-action', { ...intent, value }), icon);
				break;
			}
			case 'desktop-confirm-workspace': {
				const { intent, title, primary, secondary } = message.payload as unknown as { intent: ActionIntent; title: string; primary: string; secondary?: string };
				this.confirmWorkspaceRemoval(title, primary, secondary, () => this.send('desktop-action', { ...intent, value: 'confirmed' }));
				break;
			}
			case 'desktop-error': this.showError(message.payload as string | { title: string; primary: string; secondary: string; icon?: string }); break;
		}
	}

	popup(items: MenuItem[], pointer: { clientX: number; clientY: number }, activate: (action: string) => void): void {
		this.menu?.destroy();
		const create = (entries: MenuItem[]): GtkMenu => {
			const menu = new GtkMenu();
			menu.element.classList.add('vgtk-theme');
			for (const entry of entries) {
				if (entry.kind === 'separator') {
					menu.append(new GtkSeparator({ visible: true }));
					continue;
				}
				const properties = { label: entry.label ?? '', visible: true, sensitive: entry.sensitive !== false, src: entry.url, symbolic: entry.symbolic };
				const widget = entry.url ? new GtkImageMenuItem(properties) : new GtkMenuItem(properties);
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
		menu.connect('deactivate', () => queueMicrotask(() => {
			if (this.menu === menu) this.menu = undefined;
			menu.destroy();
		}));
		menu.popupAtPointer(pointer);
	}

	private mountDialog(dialog: GtkDialog): void {
		this.dialog?.destroy();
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

	// show_editable_file_create_dialog: GTK box packing and response semantics.
	promptName(title: string, prefill: string, onAccept: (value: string) => void, icon?: string): void {
		const dialog = new GtkDialog({ title, modal: true, 'default-width': 300 });
		const entry = new GtkEntry({ text: prefill, visible: true });
		const hbox = new GtkBox({ orientation: 'horizontal', spacing: 6, visible: true, 'margin-start': 6, 'margin-end': 6, 'margin-top': 6, 'margin-bottom': 6 });
		const image = new GtkImage({ visible: true, src: icon, 'pixel-size': 48, 'margin-start': 6, 'margin-end': 6, 'margin-top': 6, 'margin-bottom': 6 });
		const vbox = new GtkBox({ orientation: 'vertical', spacing: 3, visible: true });
		hbox.packStart(image, false, true, 0);
		hbox.packStart(vbox, true, true, 0);
		vbox.packStart(new GtkLabel({ label: 'Enter the name:', visible: true, xalign: 0 }), false, false, 0);
		vbox.packStart(entry, false, false, 0);
		dialog.add(hbox);
		dialog.addButton('Cancel', -6);
		const accept = dialog.addButton('Create', -3);
		let warningTimer: ReturnType<typeof setTimeout> | undefined;
		const cancelWarning = () => { clearTimeout(warningTimer); warningTimer = undefined; };
		const update = () => {
			cancelWarning();
			const result = checkFilename(entry.getText());
			entry.setIconFromIconName('secondary', result.icon);
			entry.element.title = result.tooltip;
			entry.element.classList.remove('warning');
			entry.element.classList.toggle('error', !result.valid);
			accept.setSensitive(result.valid);
			if (result.whitespaceWarning) warningTimer = setTimeout(() => {
				warningTimer = undefined;
				entry.setIconFromIconName('secondary', 'dialog-warning');
				entry.element.title = 'Filenames should not start or end with a space';
				entry.element.classList.add('warning');
			}, 1000);
		};
		entry.input.addEventListener('keydown', event => {
			if (event.ctrlKey && event.key === 'z') {
				event.preventDefault();
				event.stopPropagation();
				entry.setText(prefill);
			}
		});
		dialog.connect('destroy', cancelWarning);
		entry.connect('changed', update);
		update();
		dialog.setDefaultResponse(-3);
		dialog.connect('response', (_dialog, response) => {
			if (response === -3 && accept.getProperty('sensitive')) onAccept(entry.getText());
			if (this.dialog === dialog) {
				this.dialog = undefined;
				this.dialogUnmount?.();
				this.dialogUnmount = undefined;
			}
			dialog.destroy();
		});
		this.mountDialog(dialog);
		entry.grabFocus();
		const dot = prefill.lastIndexOf('.');
		entry.input.setSelectionRange(0, dot > 0 ? dot : prefill.length);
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
