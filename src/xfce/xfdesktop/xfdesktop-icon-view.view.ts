// xfdesktop src/xfdesktop-icon-view.c, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// View side of XfdesktopIconView. XfdesktopIconViewDom (below) is the
// proxy-driven widget over the translated xfdesktop-icon-view.ts.
// XfdesktopMonitorView is the frame-driven compatibility path the live
// desktop uses until the worker switches to XfdesktopIconViewProxy.
// DOM/CSS replaces upstream custom Cairo icon drawing.
import { GtkWidget, GtkImage } from '../../vgtk/index.ts';
import type { ActionIntent, DesktopFrame, DesktopIcon, DropIntent } from './messages.ts';
import { IconSelection } from './icon-selection.ts';
import { XfdesktopIconLabel } from './icon-label.ts';
import { defaultIconCellStyle, rectangleContains, rectangleIntersects } from './icon-label-geometry.ts';
import { desktopRootMenu, fileContextMenu } from './menu.ts';
import { fileIconListToFileList, fileListFromString, fileListToUriArray } from './file-utils.ts';
import type { XfdesktopView } from './xfdesktop.view.ts';
import {
	XfdesktopIconView, GDK_BUTTON1_MASK, GDK_BUTTON3_MASK,
	type GdkEventButton, type GdkEventMotion, type IconViewDragContext, type IconViewSelectionData,
	type XfdesktopIconViewBackend, type XfdesktopIconViewStyle,
} from './xfdesktop-icon-view.ts';
import { XfdesktopIconViewRemote } from './icon-view-remote.ts';
import type { IconViewToView, IconViewToWorker } from './icon-view-messages.ts';
import type { IconSurface } from './icon-view-support.ts';
import { fetchIconRaster, rasterIconUrl } from './icon-raster.ts';
import type { Pixbuf } from '../../vgtk/theme/pixbufPaint.ts';
import type { SolidRgba } from '../../vgtk/theme/cairo/cairoImageComposite.ts';
import { cssColor } from '../../vgtk/theme/paintText.ts';
import {
	GtkCellRendererState, PANGO_SCALE,
	type GtkTextDirection, type PangoLayoutSpec, type PangoMeasurer, type PangoRectangle, type XfdesktopIconLabelRender,
} from './xfdesktop-cell-renderer-icon-label.ts';
import {
	GdkDragActionMask, TARGET_XFDESKTOP_ICON, XFDESKTOP_ICON_NAME,
	type GtkTargetEntry, type Rect, type XfdesktopDragContextData,
} from './xfdesktop-icon-view-handle.ts';

const INTERNAL_DND = 'application/x-vibeos-xfdesktop-icon-list';

interface Cell {
	widget: GtkWidget;
	image: GtkImage;
	label: XfdesktopIconLabel;
	icon: DesktopIcon;
}

export class XfdesktopMonitorView {
	readonly element = document.createElement('div');
	private readonly iconView = new GtkWidget({ visible: true }, 'xfdesktopiconview');
	private readonly cells = new Map<string, Cell>();
	private readonly selection = new IconSelection();
	private readonly abort = new AbortController();
	private frame?: DesktopFrame;
	private mouseX = 0;
	private mouseY = 0;
	private keyboardFocus = false;
	private drag = false;
	private pressed?: { id: string; wasSelected: boolean; control: boolean; shift: boolean };
	private band?: { x: number; y: number; original: Set<string>; control: boolean; node: HTMLElement };
	private dropSlot?: HTMLElement;

	constructor(private readonly owner: XfdesktopView, readonly monitorId: string) {
		this.element.className = 'vgtk-xfdesktop-monitor';
		this.element.dataset.monitorId = monitorId;
		this.iconView.element.classList.add('view', 'g-XfdesktopIconView');
		this.iconView.element.tabIndex = 0;
		this.iconView.element.setAttribute('role', 'listbox');
		this.iconView.element.setAttribute('aria-multiselectable', 'true');
		this.element.append(this.iconView.element);
		// Only the window icon style still runs on this frame path; under the
		// other styles the translated icon view and the desktop window take
		// every event.
		const on = <K extends keyof HTMLElementEventMap>(name: K, callback: (event: HTMLElementEventMap[K]) => void) => {
			this.element.addEventListener(name, event => {
				if (this.frame?.iconStyle === 1) callback(event);
			}, { signal: this.abort.signal });
		};
		on('pointerdown', event => this.pointerDown(event));
		on('pointerup', event => this.pointerUp(event));
		on('pointermove', event => this.pointerMove(event));
		on('pointercancel', () => this.cancelBand());
		on('lostpointercapture', () => this.cancelBand());
		on('click', event => this.click(event));
		on('dblclick', event => this.doubleClick(event));
		on('contextmenu', event => {
			event.preventDefault();
			event.stopPropagation();
			const cell = this.cellFromTarget(event.target, event);
			if (cell && !this.selection.selected.has(cell.icon.id)) this.selection.click(cell.icon.id, false, false, true);
			else if (!cell) this.selection.clear();
			this.updateSelection();
			this.popup('root', event.clientX, event.clientY);
		});
		on('auxclick', event => {
			if (event.button === 1) {
				event.preventDefault();
				this.popup('windows', event.clientX, event.clientY);
			}
		});
		on('keydown', event => this.keyDown(event));
		on('focusout', event => {
			if (!this.element.contains(event.relatedTarget as Node | null)) {
				this.keyboardFocus = false;
				this.selection.cancelKeyboardNavigation();
				this.updateSelection();
			}
		});
		on('dragstart', event => this.dragStart(event));
		on('dragover', event => this.dragOver(event));
		on('dragleave', event => {
			if (!this.element.contains(event.relatedTarget as Node | null)) this.clearDropSlot();
		});
		on('drop', event => this.drop(event));
		on('dragend', () => { this.drag = false; this.pressed = undefined; this.clearDropSlot(); });
	}

	update(frame: DesktopFrame): void {
		this.frame = frame;
		const { monitor, grid, iconSize } = frame;
		Object.assign(this.element.style, {
			left: monitor.x + 'px', top: monitor.y + 'px', width: monitor.width + 'px', height: monitor.height + 'px',
		});
		Object.assign(this.iconView.element.style, {
			left: (monitor.workarea.x - monitor.x) + 'px', top: (monitor.workarea.y - monitor.y) + 'px',
			width: monitor.workarea.width + 'px', height: monitor.workarea.height + 'px',
		});
		this.selection.setSelectionMode(frame.iconStyle === 1 ? 'single' : 'multiple');
		if (frame.iconStyle === 1 && this.band) {
			this.band.node.remove();
			this.band = undefined;
		}
		this.selection.setItems(frame.icons);
		const ids = new Set(frame.icons.map(icon => icon.id));
		for (const [id, cell] of this.cells) {
			if (!ids.has(id)) {
				this.destroyCell(cell);
				this.cells.delete(id);
			}
		}
		for (const icon of frame.icons) {
			let cell = this.cells.get(icon.id);
			if (!cell) {
				const widget = new GtkWidget({ visible: true }, 'cell');
				widget.element.classList.add('xfdesktop-cell');
				widget.element.setAttribute('role', 'option');
				widget.element.dataset.iconId = icon.id;
				widget.element.draggable = true;
				const image = new GtkImage({ visible: true, 'pixel-size': iconSize, valign: 'center', ...(icon.url ? { src: icon.url } : {}) });
				image.image.loading = 'lazy';
				image.image.decoding = 'async';
				Object.assign(image.element.style, {
					width: iconSize + 'px', height: iconSize + 'px', flexShrink: '0', objectFit: 'contain',
					visibility: icon.url ? '' : 'hidden',
				});
				const label = new XfdesktopIconLabel(icon.label);
				widget.element.append(image.element, label.element);
				this.iconView.element.append(widget.element);
				cell = { widget, image, label, icon };
				this.cells.set(icon.id, cell);
			}
			cell.icon = icon;
			cell.image.setProperty('pixel-size', iconSize);
			if (icon.url) {
				if (cell.image.getProperty('src') !== icon.url) cell.image.setFromFile(icon.url);
				cell.image.element.style.visibility = '';
			} else {
				if (cell.image.getProperty('src')) cell.image.setFromFile('');
				cell.image.image.removeAttribute('src');
				cell.image.element.style.visibility = 'hidden';
			}
			Object.assign(cell.image.element.style, {
				width: iconSize + 'px', height: iconSize + 'px', flexShrink: '0', objectFit: 'contain',
				opacity: String(icon.opacity),
			});
			cell.label.setText(icon.label);
			cell.label.configure(iconSize, frame.cellStyle ?? defaultIconCellStyle, frame.fontSize, frame.labelColors ?? { foreground: null, background: null });
			const node = cell.widget.element;
			node.title = frame.showTooltips ? icon.tooltip : '';
			node.setAttribute('aria-label', icon.label);
			node.classList.toggle('single-click', frame.singleClick);
			node.classList.toggle('underline-hover', frame.singleClick && frame.underlineHover);
			Object.assign(node.style, {
				left: icon.x + 'px', top: icon.y + 'px', width: (grid?.slotSize ?? iconSize * 1.9 + 12) + 'px',
				minHeight: (grid?.slotSize ?? iconSize * 1.9 + 12) + 'px', padding: (frame.cellStyle ?? defaultIconCellStyle).slotPadding + 'px',
			});
		}
		this.updateSelection();
	}

	private cellFromTarget(target: EventTarget | null, point?: { clientX: number; clientY: number }): Cell | undefined {
		if (!(target instanceof Element)) return undefined;
		const id = target.closest<HTMLElement>('[data-icon-id]')?.dataset.iconId;
		const cell = id ? this.cells.get(id) : undefined;
		if (!cell || !point) return cell;
		const icon = cell.image.element.getBoundingClientRect();
		const label = cell.label.element.getBoundingClientRect();
		const padding = (this.frame?.cellStyle ?? defaultIconCellStyle).slotPadding;
		return rectangleContains({ x:icon.x, y:icon.y, width:icon.width, height:icon.height + padding }, point.clientX, point.clientY)
			|| rectangleContains(label, point.clientX, point.clientY) ? cell : undefined;
	}

	private updateSelection(): void {
		for (const [id, cell] of this.cells) {
			const selected = this.selection.selected.has(id);
			cell.widget.element.classList.toggle('selected', selected);
			cell.label.setSelected(selected);
			cell.widget.element.classList.toggle('cursor', this.selection.cursor === id);
			cell.widget.element.classList.toggle('keyboard-focus', this.keyboardFocus);
			cell.widget.element.setAttribute('aria-selected', String(selected));
		}
	}

	private selectedIcons(): DesktopIcon[] {
		return [...this.selection.selected].flatMap(id => {
			const cell = this.cells.get(id);
			return cell ? [cell.icon] : [];
		});
	}

	private slot(x: number, y: number): { row: number; col: number } {
		const grid = this.frame?.grid;
		if (!grid) return { row: -1, col: -1 };
		const rect = this.iconView.element.getBoundingClientRect();
		const row = Math.trunc((y - rect.top - grid.ymargin) / (grid.slotSize + grid.yspacing));
		const col = Math.trunc((x - rect.left - grid.xmargin) / (grid.slotSize + grid.xspacing));
		return row >= 0 && row < grid.nrows && col >= 0 && col < grid.ncols ? { row, col } : { row: -1, col: -1 };
	}

	private pointerDown(event: PointerEvent): void {
		if (event.button !== 0 && event.button !== 2) return;
		this.selection.cancelKeyboardNavigation();
		this.iconView.grabFocus();
		this.keyboardFocus = false;
		this.drag = false;
		const cell = this.cellFromTarget(event.target, event);
		if (cell) {
			this.pressed = { id: cell.icon.id, wasSelected: this.selection.selected.has(cell.icon.id), control: event.ctrlKey, shift: event.shiftKey };
			this.selection.press(cell.icon.id, event.ctrlKey, event.shiftKey, event.button === 2);
		} else {
			this.pressed = undefined;
			const original = new Set(this.selection.selected);
			if (!event.ctrlKey) this.selection.clear();
			if (event.button === 0 && !event.shiftKey && this.selection.getSelectionMode() === 'multiple') {
				const rect = this.iconView.element.getBoundingClientRect();
				const node = document.createElement('div');
				node.className = 'rubberband g-rubberband';
				node.hidden = true;
				this.iconView.element.append(node);
				this.band = { x: event.clientX - rect.left, y: event.clientY - rect.top, original, control: event.ctrlKey, node };
				this.element.setPointerCapture(event.pointerId);
			}
		}
		this.updateSelection();
	}

	private pointerMove(event: PointerEvent): void {
		this.mouseX = event.clientX;
		this.mouseY = event.clientY;
		const band = this.band;
		if (!band) return;
		const rect = this.iconView.element.getBoundingClientRect();
		const x = event.clientX - rect.left, y = event.clientY - rect.top;
		if (band.node.hidden && Math.abs(x - band.x) + Math.abs(y - band.y) < 4) return;
		const left = Math.min(x, band.x), top = Math.min(y, band.y);
		const right = Math.max(x, band.x), bottom = Math.max(y, band.y);
		band.node.hidden = false;
		Object.assign(band.node.style, { left: left + 'px', top: top + 'px', width: (right - left) + 'px', height: (bottom - top) + 'px' });
		const ids: string[] = [];
		for (const [id, cell] of this.cells) {
			// Upstream tests both icon and label rectangles, not the whole grid.
			const icon = cell.image.element.getBoundingClientRect();
			const label = cell.label.element.getBoundingClientRect();
			const padding = (this.frame?.cellStyle ?? defaultIconCellStyle).slotPadding;
			const bandRect = { x:left, y:top, width:right-left+1, height:bottom-top+1 };
			const boxes = [{ x:icon.x-rect.x, y:icon.y-rect.y, width:icon.width, height:icon.height+padding }, { x:label.x-rect.x, y:label.y-rect.y, width:label.width, height:label.height }];
			if (boxes.some(box => rectangleIntersects(box, bandRect))) ids.push(id);
		}
		this.selection.rubberBand(ids, band.original, band.control);
		this.updateSelection();
	}

	private pointerUp(event: PointerEvent): void {
		if (this.band) {
			this.cancelBand();
			if (this.element.hasPointerCapture(event.pointerId)) this.element.releasePointerCapture(event.pointerId);
		}
		const pressed = this.pressed;
		if (pressed && event.button === 0 && !this.drag && pressed.wasSelected) {
			this.selection.release(pressed.id, pressed.control && event.ctrlKey, this.cellFromTarget(event.target, event)?.icon.id === pressed.id);
			this.updateSelection();
		}
		this.pressed = undefined;
	}

	private cancelBand(): void {
		this.band?.node.remove();
		this.band = undefined;
	}

	private click(event: MouseEvent): void {
		if (this.drag || event.ctrlKey || event.button !== 0) return;
		const cell = this.cellFromTarget(event.target, event);
		if (!cell && event.shiftKey) { this.popup('root', event.clientX, event.clientY); return; }
		if (event.shiftKey) return;
		if (cell && this.frame?.singleClick && event.detail === 1) {
			this.sendAction('open', [cell.icon.id], event);
			this.selection.unselectAll();
			this.updateSelection();
		}
	}

	private doubleClick(event: MouseEvent): void {
		const cell = this.cellFromTarget(event.target, event);
		if (cell && !this.frame?.singleClick) this.sendAction('open', [cell.icon.id], event);
		if (cell) {
			this.selection.unselectAll();
			this.updateSelection();
		}
	}

	private keyDown(event: KeyboardEvent): void {
		const directions = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', Home: 'first', End: 'last' } as const;
		const direction = directions[event.key as keyof typeof directions];
		this.keyboardFocus = true;
		if (direction || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey || [...event.key].length !== 1) this.selection.cancelKeyboardNavigation();
		if (direction) this.selection.moveCursor(direction, event.ctrlKey, event.shiftKey);
		else if (event.ctrlKey && event.key.toLowerCase() === 'a') this.selection.selectAll();
		else if (event.ctrlKey && event.key === ' ') this.selection.toggleCursor();
		else if (event.key === 'Escape') this.selection.clear();
		else if (event.key === 'Enter' || event.key === ' ') this.sendAction('open', [...this.selection.selected], event);
		else if (event.key === 'Delete') this.sendAction(event.shiftKey ? 'delete' : 'trash', [...this.selection.selected], event);
		else if (event.key === 'F2') this.sendAction('rename', [...this.selection.selected], event);
		else if (event.key === 'F5') this.sendAction('reload', [], event);
		else if (event.ctrlKey && ['c', 'x', 'v'].includes(event.key.toLowerCase())) {
			this.sendAction({ c: 'copy', x: 'cut', v: 'paste' }[event.key.toLowerCase()]!, [...this.selection.selected], event);
		} else if (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') {
			const cell = this.selection.cursor ? this.cells.get(this.selection.cursor) : undefined;
			const rect = cell?.widget.element.getBoundingClientRect();
			this.popup('root', rect?.left ?? this.mouseX, rect?.bottom ?? this.mouseY);
		} else if (!event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && [...event.key].length === 1 && !/\p{C}/u.test(event.key)) {
			this.selection.keyboardNavigate(event.key);
		} else return;
		this.updateSelection();
		event.preventDefault();
		event.stopPropagation();
	}

	private dragStart(event: DragEvent): void {
		const cell = this.cellFromTarget(event.target);
		if (!cell || !event.dataTransfer) return;
		if (!this.selection.selected.has(cell.icon.id)) this.selection.click(cell.icon.id, false, false);
		const selected = this.selectedIcons();
		const ids = [cell.icon.id, ...selected.filter(icon => icon.id !== cell.icon.id).map(icon => icon.id)];
		event.dataTransfer.effectAllowed = 'all';
		event.dataTransfer.setData(INTERNAL_DND, JSON.stringify(ids));
		const uris = fileListToUriArray(fileIconListToFileList(selected));
		if (uris.length) event.dataTransfer.setData('text/uri-list', uris.join('\r\n'));
		this.drag = true;
		this.updateSelection();
	}

	private dragOver(event: DragEvent): void {
		if (!event.dataTransfer || !event.dataTransfer.types.some(type => type === INTERNAL_DND || type === 'text/uri-list')) return;
		event.preventDefault();
		event.dataTransfer.dropEffect = event.altKey || (event.ctrlKey && event.shiftKey) ? 'link' : event.ctrlKey ? 'copy' : 'move';
		const slot = this.slot(event.clientX, event.clientY);
		const grid = this.frame?.grid;
		if (!grid || slot.row < 0) return;
		if (!this.dropSlot) {
			this.dropSlot = document.createElement('div');
			this.dropSlot.className = 'drop-slot';
			this.iconView.element.append(this.dropSlot);
		}
		Object.assign(this.dropSlot.style, {
			left: (grid.xmargin + slot.col * (grid.slotSize + grid.xspacing)) + 'px',
			top: (grid.ymargin + slot.row * (grid.slotSize + grid.yspacing)) + 'px',
			width: grid.slotSize + 'px', height: grid.slotSize + 'px',
		});
	}

	private clearDropSlot(): void {
		this.dropSlot?.remove();
		this.dropSlot = undefined;
	}

	private drop(event: DragEvent): void {
		this.clearDropSlot();
		if (!event.dataTransfer) return;
		event.preventDefault();
		let ids: string[] = [];
		try {
			const parsed: unknown = JSON.parse(event.dataTransfer.getData(INTERNAL_DND));
			if (Array.isArray(parsed) && parsed.every(id => typeof id === 'string')) ids = parsed;
		} catch {
			// External file drags carry URIs, not internal view IDs.
		}
		const uris = fileListFromString(event.dataTransfer.getData('text/uri-list')).filter(path => path.startsWith('/')).map(path => fileListToUriArray([path])[0]);
		if (!ids.length && !uris.length) return;
		const target = this.cellFromTarget(event.target, event);
		const slot = this.slot(event.clientX, event.clientY);
		const intent: DropIntent = {
			ids, uris, targetId: target?.icon.id, monitorId: this.monitorId, ...slot,
			action: event.altKey || (event.ctrlKey && event.shiftKey) ? 'link' : event.ctrlKey ? 'copy' : 'move', time: Math.trunc(event.timeStamp),
		};
		this.owner.send('desktop-drop', intent);
		this.drag = false;
	}

	sendAction(action: string, ids: string[], event?: Event, value?: string, slot?: { row: number; col: number }): void {
		const intent: ActionIntent = {
			action, ids, monitorId: this.monitorId, time: Math.trunc(event?.timeStamp ?? performance.now()), value, ...slot,
		};
		this.owner.send('desktop-action', intent);
	}

	popup(kind: 'root' | 'windows', x = this.mouseX, y = this.mouseY): void {
		const cache = this.owner.menus;
		if (!cache) return;
		const selected = this.selectedIcons();
		const items = kind === 'windows' ? cache.windows : selected.length ? fileContextMenu(selected, cache, this.frame?.showDelete ?? true, false) : desktopRootMenu(cache, this.frame?.iconStyle ?? 2, this.frame?.canCycle ?? false);
		if (!items.length) return;
		this.owner.popup(items, { clientX: x, clientY: y }, (action) => {
			const ids = selected.map(icon => icon.id);
			const slot = this.slot(x, y);
			this.sendAction(action, ids, undefined, undefined, slot);
		});
	}

	private destroyCell(cell: Cell): void {
		cell.image.destroy();
		cell.label.destroy();
		cell.widget.destroy();
	}

	dispose(): void {
		this.abort.abort();
		this.selection.cancelKeyboardNavigation();
		this.cancelBand();
		this.clearDropSlot();
		for (const cell of this.cells.values()) this.destroyCell(cell);
		this.cells.clear();
		this.iconView.destroy();
		this.element.remove();
	}
}

// The proxy-driven XfdesktopIconView, view side. XfdesktopIconViewDom is the
// GtkWidget half: its element is the icon view's GdkWindow, it turns DOM
// events into the GdkEvents the translated handlers take, measures text with
// the DOM, paints draw() as positioned elements and runs browser drags as
// GdkDragContexts. XfdesktopIconViewHost routes ICON_VIEW_MESSAGE payloads.

const PREFETCH_MIME = 'application/x-vibeos-xfdesktop-icon-drag';

/** gdk_keyval_name for a KeyboardEvent. */
export function gdkKeyvalName(event: Pick<KeyboardEvent, 'key' | 'location'>): string {
	const keypad = event.location === 3;
	const named: Record<string, string> = {
		ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Home: 'Home', End: 'End',
		PageUp: 'Page_Up', PageDown: 'Page_Down', Enter: 'Return', Escape: 'Escape', Delete: 'Delete', Insert: 'Insert',
		Backspace: 'BackSpace', Tab: 'Tab', ContextMenu: 'Menu', ' ': 'space',
	};
	if (keypad && event.key === 'Enter') return 'KP_Enter';
	const name = named[event.key];
	if (name) return keypad && !['Return', 'Tab', 'BackSpace', 'Escape'].includes(name) ? 'KP_' + name : name;
	return event.key;
}

/** gdk_keyval_to_unicode for the same key. */
export function gdkKeyvalToUnicode(event: Pick<KeyboardEvent, 'key'>): number {
	const control: Record<string, number> = { Enter: 0x0d, Escape: 0x1b, Tab: 0x09, Backspace: 0x08, Delete: 0x7f };
	if (control[event.key] !== undefined) return control[event.key];
	const chars = [...event.key];
	return chars.length === 1 ? chars[0].codePointAt(0)! : 0;
}

/** GdkModifierType bits of a DOM event, with the pressed buttons. */
export function gdkEventState(event: MouseEvent | KeyboardEvent): number {
	let state = 0;
	if (event.shiftKey) state |= 1 << 0;
	if (event.ctrlKey) state |= 1 << 2;
	if (event.altKey) state |= 1 << 3;
	if (event.metaKey) state |= 1 << 26;
	if ('buttons' in event) {
		if (event.buttons & 1) state |= GDK_BUTTON1_MASK;
		if (event.buttons & 4) state |= 1 << 9;
		if (event.buttons & 2) state |= GDK_BUTTON3_MASK;
	}
	return state;
}

/** PangoMeasurer over a hidden label element styled like the real labels. */
export class DomPangoMeasurer implements PangoMeasurer {
	private readonly box: HTMLElement;
	private readonly text: HTMLElement;
	private readonly cache = new Map<string, PangoRectangle>();
	private readonly charWidths = new Map<number | null, number>();
	private readonly lineHeights = new Map<number | null, number>();

	constructor(parent: HTMLElement) {
		this.box = parent.ownerDocument.createElement('div');
		this.box.className = 'g-XfdesktopIconView view cell label xfdesktop-measure';
		this.box.setAttribute('aria-hidden', 'true');
		Object.assign(this.box.style, { position: 'absolute', visibility: 'hidden', pointerEvents: 'none', left: '0', top: '0', padding: '0', whiteSpace: 'pre-wrap' });
		this.text = parent.ownerDocument.createElement('span');
		this.box.append(this.text);
		parent.append(this.box);
	}

	invalidate(): void {
		this.cache.clear();
		this.charWidths.clear();
		this.lineHeights.clear();
	}

	lineHeight(fontSize: number | null): number {
		const cached = this.lineHeights.get(fontSize);
		if (cached !== undefined) return cached;
		this.box.style.fontSize = fontSize === null ? '' : fontSize / PANGO_SCALE + 'pt';
		const computed = getComputedStyle(this.box);
		const px = parseFloat(computed.fontSize) || 13;
		const lh = parseFloat(computed.lineHeight) || Math.round(px * 1.2);
		this.lineHeights.set(fontSize, lh);
		return lh;
	}

	private apply(spec: Readonly<PangoLayoutSpec>): void {
		const style = this.box.style;
		style.width = spec.width < 0 ? 'max-content' : spec.width / PANGO_SCALE + 'px';
		style.fontSize = spec.fontSize === null ? '' : spec.fontSize / PANGO_SCALE + 'pt';
		style.overflowWrap = spec.wrap === 'word' ? 'normal' : 'anywhere';
		style.wordBreak = spec.wrap === 'char' ? 'break-all' : 'normal';
		style.hyphens = spec.attributes.insertHyphens === false ? 'manual' : 'auto';
		this.text.textContent = spec.text;
	}

	logicalExtents(spec: Readonly<PangoLayoutSpec>): PangoRectangle {
		const key = JSON.stringify(spec);
		const cached = this.cache.get(key);
		if (cached) return { ...cached };
		const lineHeight = this.lineHeight(spec.fontSize);
		this.apply(spec);
		let lines = [...this.text.getClientRects()];
		if (!lines.length) lines = [new DOMRect(0, 0, 0, lineHeight)];
		let count = lines.length;
		if (spec.ellipsize !== 'none' && spec.height >= 0) count = Math.min(count, Math.max(1, Math.floor(spec.height / PANGO_SCALE / lineHeight)));
		else if (spec.ellipsize !== 'none' && spec.height < -1) count = Math.min(count, -spec.height);
		const widest = Math.max(...lines.slice(0, count).map(line => line.width));
		const width = spec.width < 0 ? widest : Math.min(widest, spec.width / PANGO_SCALE);
		const result = { x: 0, y: 0, width: Math.round(width * PANGO_SCALE), height: Math.round(count * lineHeight * PANGO_SCALE) };
		if (this.cache.size > 2000) this.cache.clear();
		this.cache.set(key, result);
		return { ...result };
	}

	approximateCharWidth(spec: Readonly<PangoLayoutSpec>): number {
		const cached = this.charWidths.get(spec.fontSize);
		if (cached !== undefined) return cached;
		this.apply({ ...spec, text: 'abcdefghijklmnopqrstuvwxyz', width: -1 });
		const width = Math.round((this.text.getBoundingClientRect().width / 26) * PANGO_SCALE);
		this.charWidths.set(spec.fontSize, width);
		return width;
	}

	dispose(): void {
		this.box.remove();
	}
}

/** What the XfceDesktop window around the icon view provides. */
export interface XfdesktopIconViewDomOwner {
	/** ICON_VIEW_MESSAGE to the worker. */
	send(message: IconViewToWorker): void;
	/** The button press propagating to XfceDesktop (widget coordinates); true if handled. */
	propagateButtonPress(monitorId: string, event: GdkEventButton): boolean;
	/** True when the toplevel's accel group takes this key before the icon view (GTK order). */
	isAccelerator?(keyval: string, state: number): boolean;
	/** A key the icon view did not consume, for the accel group in the worker. */
	keyUnhandled?(monitorId: string, keyval: string, state: number, event: KeyboardEvent): void;
	/** gtk_window_set_accept_focus on the toplevel. */
	setAcceptFocus?(monitorId: string, accept: boolean): void;
}

interface DomDrag {
	data: XfdesktopDragContextData;
	source: XfdesktopIconViewDom | null;
	sourceContext: IconViewDragContext | null;
	external: Record<string, string | null>;
}

const activeDrags = new Map<number, DomDrag>();
let dragSequence = 0;

const dropEffects: Array<[number, DataTransfer['dropEffect']]> = [
	[GdkDragActionMask.Move, 'move'], [GdkDragActionMask.Copy, 'copy'], [GdkDragActionMask.Link, 'link'],
];

function effectAllowed(actions: number): DataTransfer['effectAllowed'] {
	const copy = (actions & GdkDragActionMask.Copy) !== 0, move = (actions & GdkDragActionMask.Move) !== 0, link = (actions & GdkDragActionMask.Link) !== 0;
	if (copy && move && link) return 'all';
	if (copy && move) return 'copyMove';
	if (copy && link) return 'copyLink';
	if (move && link) return 'linkMove';
	return copy ? 'copy' : move ? 'move' : link ? 'link' : 'none';
}

function actionsFromEffect(effect: string): number {
	switch (effect) {
		case 'copy': return GdkDragActionMask.Copy;
		case 'move': return GdkDragActionMask.Move;
		case 'link': return GdkDragActionMask.Link;
		case 'copyMove': return GdkDragActionMask.Copy | GdkDragActionMask.Move;
		case 'copyLink': return GdkDragActionMask.Copy | GdkDragActionMask.Link;
		case 'linkMove': return GdkDragActionMask.Link | GdkDragActionMask.Move;
		case 'none': return 0;
		default: return GdkDragActionMask.Copy | GdkDragActionMask.Move | GdkDragActionMask.Link;
	}
}

// GDK's suggested action from the modifiers held during a drag.
function suggestedAction(event: DragEvent, actions: number): number {
	const wanted = event.ctrlKey && event.shiftKey || event.altKey ? GdkDragActionMask.Link
		: event.ctrlKey ? GdkDragActionMask.Copy : event.shiftKey ? GdkDragActionMask.Move : GdkDragActionMask.Move;
	return actions & wanted ? wanted : actions & GdkDragActionMask.Move ? GdkDragActionMask.Move : actions & GdkDragActionMask.Copy ? GdkDragActionMask.Copy : actions & GdkDragActionMask.Link;
}

class DomDragContext implements IconViewDragContext {
	readonly objects = new Map<string, unknown>();
	lastStatus = 0;
	finished: boolean | null = null;
	cancelled = false;
	iconSurface: IconSurface | null = null;

	constructor(readonly data: XfdesktopDragContextData, private readonly drag: DomDrag, private readonly dest: XfdesktopIconViewDom | null,
		private readonly position: () => { x: number; y: number }) {}

	status(action: number): void { this.lastStatus = action; }
	finish(success: boolean): void { this.finished = success; }
	cancel(): void { this.cancelled = true; }
	setIconSurface(surface: IconSurface): void { this.iconSurface = surface; }

	// gtk_drag_get_data: the source answers (drag-data-get), the destination
	// receives it (drag-data-received).
	getData(widget: XfdesktopIconView, target: string, time: number): void {
		const selection: IconViewSelectionData = { target, length: -1, data: null };
		const source = this.drag.source;
		if (target === XFDESKTOP_ICON_NAME && source && this.drag.sourceContext) {
			source.remote.view.dragDataGet(this.drag.sourceContext, selection, TARGET_XFDESKTOP_ICON, time);
		} else {
			selection.data = this.drag.external[target] ?? null;
			selection.length = selection.data === null ? -1 : selection.data.length;
		}
		const dest = this.dest;
		if (!dest || dest.remote.view !== widget) return;
		const info = widget.getDragDestTargets().find(entry => entry.target === target)?.info ?? 0;
		const { x, y } = this.position();
		void dest.remote.dragDataReceived(this, x, y, selection, info, time);
	}
}

export class XfdesktopIconViewDom implements XfdesktopIconViewBackend {
	readonly element: HTMLElement;
	readonly remote: XfdesktopIconViewRemote;
	readonly measurer: DomPangoMeasurer;
	private readonly abort = new AbortController();
	private readonly cells = new Map<string, {
		root: HTMLElement;
		icon: HTMLElement;
		image: HTMLImageElement;
		overlays: readonly (readonly ['insensitive' | 'selected' | 'prelit', HTMLElement])[];
		label: HTMLElement;
		text: HTMLElement;
		lastSig: string;
	}>();
	private readonly decorations: { band: HTMLElement; highlight: HTMLElement; tooltip: HTMLElement };
	private readonly icons = new Map<string, Pixbuf | null>();
	private readonly rasters = new Map<string, string | null>();
	private readonly fallbackSizes = new Map<string, { width: number; height: number }>();
	private drawQueued = false;
	private grabbed = false;
	private nativeDragStart = false;
	private sourceActions: number = GdkDragActionMask.Move;
	private destActions: number | null = GdkDragActionMask.Move;
	private prefetched: Promise<Record<string, string | null>> | null = null;
	private prefetchedData: Record<string, string | null> = {};
	private dropContexts = new Map<number, DomDragContext>();
	private dragPosition = { x: 0, y: 0 };
	private motionPending = false;
	private tooltipTimer: ReturnType<typeof setTimeout> | undefined;
	private tooltipRevision = 0;
	private labelCss: HTMLStyleElement | null = null;
	private stateColors: { insensitive: SolidRgba; active: SolidRgba; foreground: SolidRgba } | null = null;

	constructor(readonly owner: XfdesktopIconViewDomOwner, id: string, readonly monitorId: string, properties: Record<string, unknown>) {
		const document = globalThis.document;
		this.element = document.createElement('div');
		this.element.className = 'g-XfdesktopIconView view xfdesktop-icon-view';
		this.element.tabIndex = 0;
		this.element.setAttribute('role', 'listbox');
		this.element.dataset.iconViewId = id;
		Object.assign(this.element.style, { position: 'absolute', overflow: 'hidden', outline: 'none' });
		this.measurer = new DomPangoMeasurer(this.element);
		const decoration = (className: string) => {
			const node = document.createElement('div');
			node.className = className;
			node.hidden = true;
			Object.assign(node.style, { position: 'absolute', pointerEvents: 'none', boxSizing: 'border-box', zIndex: '100000' });
			this.element.append(node);
			return node;
		};
		this.decorations = {
			band: decoration('rubberband g-rubberband'),
			highlight: decoration('drop-slot xfdesktop-highlight'),
			tooltip: decoration('tooltip g-tooltip background xfdesktop-tooltip'),
		};
		this.remote = new XfdesktopIconViewRemote({ id, monitorId, backend: this, send: message => owner.send(message) }, properties);
		this.listen();
	}

	/** gtk_widget_realize once the element is in the document. */
	attach(parent: HTMLElement, allocation: Rect): void {
		parent.append(this.element);
		this.sizeAllocate(allocation);
		if (!this.remote.view.realized) this.remote.view.realize();
		this.remote.flushState();
		this.queueDraw();
	}

	/** gtk_widget_size_allocate from the holder (workarea in monitor coordinates). */
	sizeAllocate(allocation: Rect): void {
		Object.assign(this.element.style, { left: allocation.x + 'px', top: allocation.y + 'px', width: allocation.width + 'px', height: allocation.height + 'px' });
		this.remote.view.sizeAllocate(allocation);
		this.remote.flushState();
	}

	/** style_updated after a theme change; measurements start over. */
	styleUpdated(): void {
		this.stateColors = null;
		this.measurer.invalidate();
		for (const cell of this.cells.values()) cell.lastSig = '';
		this.remote.view.styleUpdated();
		this.remote.view.invalidateAll(true);
		this.remote.flushState();
	}

	// XfdesktopIconViewBackend
	getDirection(): GtkTextDirection {
		return getComputedStyle(this.element).direction === 'rtl' ? 'rtl' : 'ltr';
	}
	getScaleFactor(): number {
		return Math.max(1, Math.round(globalThis.devicePixelRatio || 1));
	}
	styleGet(): Partial<XfdesktopIconViewStyle> {
		const style = getComputedStyle(this.element);
		const number = (name: string) => {
			const value = parseFloat(style.getPropertyValue('--XfdesktopIconView-' + name));
			return Number.isFinite(value) ? value : undefined;
		};
		const ellipsize = style.getPropertyValue('--XfdesktopIconView-ellipsize-icon-labels').trim();
		return {
			cellSpacing: number('cell-spacing'), cellPadding: number('cell-padding'),
			cellTextWidthProportion: number('cell-text-width-proportion'), labelRadius: number('label-radius'),
			tooltipSize: number('tooltip-size'),
			ellipsizeIconLabels: ellipsize === '' ? undefined : ellipsize !== 'false' && ellipsize !== '0',
		};
	}
	queueDrawArea(): void { this.queueDraw(); }
	queueDrawRegion(): void { this.queueDraw(); }
	grabFocus(): void {
		if (this.element.ownerDocument.activeElement !== this.element) this.element.focus({ preventScroll: true });
	}
	hasFocus(): boolean { return this.element.ownerDocument.activeElement === this.element; }
	grabAdd(): void { this.grabbed = true; }
	grabRemove(): void { this.grabbed = false; }
	hasGrab(): boolean { return this.grabbed; }
	setCursor(cursor: 'hand2' | null): void { this.element.style.cursor = cursor === 'hand2' ? 'pointer' : ''; }
	getMenuPopupDelay(): number { return 225; }
	dragCheckThreshold(startX: number, startY: number, x: number, y: number): boolean {
		// The browser starts native drags before GTK's 8 px; its dragstart is
		// the motion that crosses the threshold.
		return this.nativeDragStart || Math.abs(x - startX) > 8 || Math.abs(y - startY) > 8;
	}
	dragBegin(targets: readonly GtkTargetEntry[], actions: number, _button: number, _event: GdkEventMotion): void {
		this.beginNativeDrag?.(targets, actions);
	}
	dragSourceSet(actions: number): void { this.sourceActions = actions; }
	dragDestSet(actions: number): void { this.destActions = actions; }
	dragDestUnset(): void { this.destActions = null; }
	private ensureIconRaster(url: string, notifyLayout: boolean): void {
		if (this.icons.has(url)) return;
		this.icons.set(url, null);
		void fetchIconRaster(url).then(pix => {
			if (this.abort.signal.aborted) return;
			this.icons.set(url, pix);
			if (notifyLayout) {
				this.remote.view.iconThemeChanged();
				this.remote.flushState();
			}
			this.queueDraw();
		}, () => {
			// Preserve natural thumbnail geometry when fetch/decoding is not
			// available but the original image can still be displayed.
			if (this.abort.signal.aborted || !notifyLayout) return;
			const image = new Image();
			image.onload = () => {
				if (this.abort.signal.aborted) return;
				this.fallbackSizes.set(url, { width: image.naturalWidth, height: image.naturalHeight });
				this.remote.view.iconThemeChanged();
				this.remote.flushState();
			};
			image.src = url;
		});
	}

	loadIcon(url: string, size: number, scale: number, isFile: boolean): { width: number; height: number } | null {
		// Themed icons always occupy the exact iconSize x iconSize box; avoid
		// eagerly fetching/decoding PNG rasters or triggering full iconThemeChanged
		// relayouts on boot. File thumbnails still probe natural aspect ratio lazily.
		if (!isFile) return { width: size * scale, height: size * scale };
		this.ensureIconRaster(url, true);
		const natural = this.icons.get(url) ?? this.fallbackSizes.get(url);
		if (!natural) return null;
		const ratio = size * scale / Math.max(natural.width, natural.height);
		return { width: Math.max(1, Math.round(natural.width * ratio)), height: Math.max(1, Math.round(natural.height * ratio)) };
	}

	private iconStateColor(property: string, insensitive: boolean): SolidRgba {
		const probe = this.element.ownerDocument.createElement('div');
		probe.className = this.element.className;
		probe.style.cssText = 'position:absolute;width:0;height:0;visibility:hidden;pointer-events:none';
		probe.style.color = 'var(' + property + ', inherit)';
		if (insensitive) probe.setAttribute('aria-disabled', 'true');
		this.element.append(probe);
		// Use the state-specific theme foreground, not the browser's OS
		// Highlight color. A separately supplied GTK active color wins.
		const style = getComputedStyle(probe);
		const explicit = style.getPropertyValue(property).trim();
		if (!explicit) probe.style.removeProperty('color');
		const color = cssColor(getComputedStyle(probe).color);
		probe.remove();
		return color ? [color.red, color.green, color.blue, color.alpha] : [0, 0, 0, 1];
	}

	private getStateColors(): { insensitive: SolidRgba; active: SolidRgba; foreground: SolidRgba } {
		this.stateColors ??= {
			insensitive: this.iconStateColor('--xfdesktop-insensitive-color', true),
			active: this.iconStateColor('--xfdesktop-active-color', false),
			foreground: this.iconStateColor('--xfdesktop-label-color', false),
		};
		return this.stateColors;
	}

	private rasterForSurface(surface: IconSurface): string | null {
		// Idle non-symbolic single-stage icons with full opacity render directly via
		// <img> without JS PNG decode/scale/re-encode overhead.
		if (
			surface.opacity === 1 &&
			!surface.effects.insensitive &&
			!surface.effects.selected &&
			!surface.effects.prelit &&
			!surface.symbolic &&
			!surface.stage1
		) {
			return null;
		}
		this.ensureIconRaster(surface.url, false);
		const source = this.icons.get(surface.url);
		if (!source) return null;
		const { insensitive, active, foreground } = this.getStateColors();
		const key = JSON.stringify([surface, insensitive, active, surface.symbolic ? foreground : null]);
		if (!this.rasters.has(key)) {
			// Bound the per-view state/size cache. The original pixbuf remains
			// available for subsequent sizes and selected/unselected states.
			// Evict only completed inactive entries, never an entire pending
			// batch. Keep enough for every displayed icon and its states.
			const capacity = Math.max(256, this.cells.size * 8);
			if (this.rasters.size >= capacity) {
				const old = [...this.rasters].find(([, value]) => value !== null)?.[0];
				if (old !== undefined) this.rasters.delete(old);
			}
			this.rasters.set(key, null);
			void rasterIconUrl(source, surface, insensitive, active, foreground).then(url => {
				if (this.abort.signal.aborted || !this.rasters.has(key)) return;
				this.rasters.set(key, url);
				this.queueDraw();
			}, () => {});
		}
		return this.rasters.get(key) ?? null;
	}

	propagateButtonPress(event: GdkEventButton): boolean { return this.owner.propagateButtonPress(this.monitorId, event); }
	setToplevelFocus(acceptFocus: boolean): void { this.owner.setAcceptFocus?.(this.monitorId, acceptFocus); }
	setLabelBgCss(css: string | null): void {
		this.labelCss?.remove();
		this.labelCss = null;
		if (css === null) return;
		// GTK_STYLE_PROVIDER_PRIORITY_USER outranks the theme in every state.
		const style = this.element.ownerDocument.createElement('style');
		style.textContent = css.replace('XfdesktopIconView.view.label', '.g-XfdesktopIconView.view.label').replace(/;\s*\}$/, ' !important;}');
		this.element.ownerDocument.head.append(style);
		this.labelCss = style;
	}
	warning(message: string): void { console.warn('xfdesktop: ' + message); }

	private beginNativeDrag?: (targets: readonly GtkTargetEntry[], actions: number) => void;

	private point(event: MouseEvent): { x: number; y: number } {
		const rect = this.element.getBoundingClientRect();
		return { x: event.clientX - rect.left, y: event.clientY - rect.top };
	}

	private buttonEvent(event: MouseEvent, type: GdkEventButton['type']): GdkEventButton {
		return { type, button: event.button + 1, ...this.point(event), state: gdkEventState(event), time: Math.trunc(event.timeStamp) };
	}

	private listen(): void {
		const signal = this.abort.signal;
		const element = this.element;
		const document = element.ownerDocument;
		const view = this.remote.view;
		element.addEventListener('mousedown', event => {
			this.hideTooltip();
			let handled = view.buttonPress(this.buttonEvent(event, 'button-press'));
			if (event.detail === 2) handled = view.buttonPress(this.buttonEvent(event, '2button-press')) || handled;
			if (!handled) handled = this.propagateButtonPress(this.buttonEvent(event, event.detail === 2 ? '2button-press' : 'button-press'));
			if (handled && event.button !== 0) event.preventDefault();
			if (view.maybeBeginDrag && view.cursor) this.prefetchSourceData(event);
			this.remote.flushState();
		}, { signal });
		document.addEventListener('mouseup', event => {
			if (!this.grabbed && !element.contains(event.target as Node)) return;
			view.buttonRelease(this.buttonEvent(event, 'button-release'));
			this.remote.flushState();
		}, { signal });
		document.addEventListener('mousemove', event => {
			if (!this.grabbed && !element.contains(event.target as Node)) return;
			const pt = this.point(event);
			view.motionNotify({ ...pt, state: gdkEventState(event), time: Math.trunc(event.timeStamp) });
			this.scheduleTooltip(pt);
			if (view.definitelyRubberBanding || view.definitelyDragging) this.remote.flushState();
		}, { signal });
		element.addEventListener('mouseleave', () => {
			this.hideTooltip();
			view.leaveNotify();
		}, { signal });
		element.addEventListener('contextmenu', event => event.preventDefault(), { signal });
		element.addEventListener('focus', () => { view.focusIn(); this.queueDraw(); }, { signal });
		element.addEventListener('blur', () => { view.focusOut(); this.queueDraw(); this.remote.flushState(); }, { signal });
		element.addEventListener('keydown', event => {
			const keyval = gdkKeyvalName(event);
			const state = gdkEventState(event);
			if (this.owner.isAccelerator?.(keyval, state)) return;
			if (view.keyPress({ keyval, unicode: gdkKeyvalToUnicode(event), state, time: Math.trunc(event.timeStamp) })) {
				event.preventDefault();
				event.stopPropagation();
			} else {
				this.owner.keyUnhandled?.(this.monitorId, keyval, state, event);
			}
			this.remote.flushState();
		}, { signal });
		element.addEventListener('dragstart', event => this.dragStart(event), { signal });
		element.addEventListener('dragend', () => {
			for (const [id, drag] of activeDrags) if (drag.source === this) activeDrags.delete(id);
			view.buttonRelease({ type: 'button-release', button: 0, x: 0, y: 0, state: 0, time: 0 });
			this.remote.flushState();
		}, { signal });
		element.addEventListener('dragover', event => this.dragOver(event), { signal });
		element.addEventListener('dragleave', event => {
			if (element.contains(event.relatedTarget as Node | null)) return;
			const context = this.dropContexts.get(this.currentDragId(event) ?? -1);
			if (context) {
				void this.remote.dragLeave(context, Math.trunc(event.timeStamp));
				this.dropContexts.delete(context.data.dragId);
				if (context.data.sourceIconViewId === null) {
					activeDrags.delete(context.data.dragId);
					this.externalDrag = undefined;
				}
			}
		}, { signal });
		element.addEventListener('drop', event => this.drop(event), { signal });
	}

	private prefetchSourceData(event: MouseEvent): void {
		const view = this.remote.view;
		const foreign = view.sourceTargets.filter(entry => entry.target !== XFDESKTOP_ICON_NAME).map(entry => entry.target);
		this.prefetchedData = {};
		if (!foreign.length) return;
		const data: XfdesktopDragContextData = {
			dragId: dragSequence + 1, targets: view.sourceTargets.map(entry => entry.target), actions: this.sourceActions,
			suggestedAction: GdkDragActionMask.Move, selectedAction: GdkDragActionMask.Move, sourceIconViewId: this.remote.id,
		};
		const context = new DomDragContext(data, { data, source: this, sourceContext: null, external: {} }, null, () => this.point(event));
		const pending = this.remote.requestSourceData(context, foreign, Math.trunc(event.timeStamp));
		this.prefetched = pending;
		void pending.then(result => { if (this.prefetched === pending) this.prefetchedData = result; });
	}

	private dragStart(event: DragEvent): void {
		const transfer = event.dataTransfer;
		const view = this.remote.view;
		if (!transfer) { event.preventDefault(); return; }
		let begun = false;
		this.beginNativeDrag = (targets, actions) => {
			begun = true;
			const dragId = ++dragSequence;
			const data: XfdesktopDragContextData = {
				dragId, targets: targets.map(entry => entry.target), actions, suggestedAction: GdkDragActionMask.Move,
				selectedAction: GdkDragActionMask.Move, sourceIconViewId: this.remote.id,
			};
			const drag: DomDrag = { data, source: this, sourceContext: null, external: { ...this.prefetchedData } };
			const context = new DomDragContext(data, drag, null, () => this.dragPosition);
			drag.sourceContext = context;
			activeDrags.set(dragId, drag);
			transfer.effectAllowed = effectAllowed(actions);
			transfer.setData(PREFETCH_MIME, String(dragId));
			for (const [target, value] of Object.entries(this.prefetchedData)) if (value !== null) transfer.setData(target, value);
			// The drag-begin class handler sets the drag icon.
			view.dragBegin(context);
			const surface = context.iconSurface;
			const image = surface ? [...this.cells.values()].find(cell => cell.image.dataset.sourceUrl === surface.url)?.image : undefined;
			if (image) transfer.setDragImage(image, Math.trunc(image.width / 2), Math.trunc(image.height / 2));
		};
		this.nativeDragStart = true;
		try {
			view.motionNotify({ ...this.point(event), state: gdkEventState(event) | GDK_BUTTON1_MASK, time: Math.trunc(event.timeStamp) });
		} finally {
			this.nativeDragStart = false;
			this.beginNativeDrag = undefined;
		}
		if (!begun) event.preventDefault();
		this.remote.flushState();
	}

	private currentDragId(event: DragEvent): number | null {
		const transfer = event.dataTransfer;
		if (!transfer || !transfer.types.includes(PREFETCH_MIME)) return this.externalDragId(event);
		// Only the drop event may read the data; the active drag is the
		// newest one this document started.
		return dragSequence;
	}

	private externalDrag?: { id: number; types: string };

	private externalDragId(event: DragEvent): number {
		const types = [...(event.dataTransfer?.types ?? [])].join(',');
		if (!this.externalDrag || this.externalDrag.types !== types || !activeDrags.has(this.externalDrag.id)) {
			const id = ++dragSequence;
			const actions = actionsFromEffect(event.dataTransfer?.effectAllowed ?? 'all');
			activeDrags.set(id, {
				data: { dragId: id, targets: types ? types.split(',').filter(type => type !== 'Files') : [], actions, suggestedAction: suggestedAction(event, actions), selectedAction: 0, sourceIconViewId: null },
				source: null, sourceContext: null, external: {},
			});
			this.externalDrag = { id, types };
		}
		return this.externalDrag.id;
	}

	private destContext(event: DragEvent): DomDragContext | null {
		const id = this.currentDragId(event);
		const drag = id === null ? undefined : activeDrags.get(id);
		if (!drag) return null;
		let context = this.dropContexts.get(drag.data.dragId);
		if (!context) {
			context = new DomDragContext({ ...drag.data }, drag, this, () => this.dragPosition);
			this.dropContexts.set(drag.data.dragId, context);
		}
		return context;
	}

	private dragOver(event: DragEvent): void {
		if (this.destActions === null || !event.dataTransfer) return;
		const context = this.destContext(event);
		if (!context) return;
		event.preventDefault();
		const point = this.point(event);
		this.dragPosition = point;
		context.data.suggestedAction = suggestedAction(event, context.data.actions);
		event.dataTransfer.dropEffect = dropEffects.find(([bit]) => context.lastStatus & bit)?.[1] ?? 'none';
		// A motion can first request data and return status 0; the next
		// dragover at the same coordinates must ask again after that data
		// arrived. Modifier changes also do not require pointer motion.
		if (this.motionPending) return;
		this.motionPending = true;
		void this.remote.dragMotion(context, point.x, point.y, Math.trunc(event.timeStamp)).finally(() => { this.motionPending = false; });
	}

	private drop(event: DragEvent): void {
		if (this.destActions === null || !event.dataTransfer) return;
		const context = this.destContext(event);
		if (!context) return;
		event.preventDefault();
		const drag = activeDrags.get(context.data.dragId);
		if (drag && !drag.source) {
			for (const type of event.dataTransfer.types) if (type !== 'Files') drag.external[type] = event.dataTransfer.getData(type);
		}
		this.dragPosition = this.point(event);
		context.data.suggestedAction = suggestedAction(event, context.data.actions);
		const { x, y } = this.dragPosition;
		void this.remote.dragDrop(context, x, y, Math.trunc(event.timeStamp)).finally(() => {
			this.dropContexts.delete(context.data.dragId);
			if (context.data.sourceIconViewId === null) activeDrags.delete(context.data.dragId);
			this.externalDrag = undefined;
		});
	}

	private scheduleTooltip(point: { x: number; y: number }): void {
		clearTimeout(this.tooltipTimer);
		const revision = ++this.tooltipRevision;
		if (!this.remote.view.hasTooltip) return;
		// gtk-tooltip-timeout
		this.tooltipTimer = setTimeout(() => void this.showTooltipAt(point.x, point.y, revision), 500);
	}

	private async showTooltipAt(x: number, y: number, revision: number): Promise<void> {
		const tip = await this.remote.queryTooltip(x, y, false);
		if (revision !== this.tooltipRevision || this.abort.signal.aborted) return;
		const node = this.decorations.tooltip;
		if (!tip) { node.hidden = true; return; }
		node.replaceChildren();
		Object.assign(node.style, { display: 'flex', gap: '8px', alignItems: 'center', pointerEvents: 'none' });
		if (tip.icon) {
			const image = node.ownerDocument.createElement('img');
			image.src = tip.icon;
			image.width = image.height = tip.iconSize;
			image.style.objectFit = 'contain';
			node.append(image);
		}
		if (tip.text !== null) {
			const label = node.ownerDocument.createElement('span');
			label.className = 'g-label';
			label.textContent = tip.text;
			label.style.whiteSpace = 'pre';
			node.append(label);
		}
		const area = tip.tipArea ?? { x, y, width: 0, height: 0 };
		node.style.left = area.x + 'px';
		node.style.top = area.y + area.height + 4 + 'px';
		node.hidden = false;
	}

	private hideTooltip(): void {
		this.tooltipRevision++;
		clearTimeout(this.tooltipTimer);
		this.decorations.tooltip.hidden = true;
	}

	/** gtk_widget_queue_draw: one repaint per frame. */
	queueDraw(): void {
		if (this.drawQueued) return;
		this.drawQueued = true;
		const run = () => { this.drawQueued = false; this.paint(); };
		if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
		else queueMicrotask(run);
	}

	private cell(key: string) {
		let cell = this.cells.get(key);
		if (cell) return cell;
		const document = this.element.ownerDocument;
		const root = document.createElement('div');
		root.className = 'xfdesktop-cell';
		root.dataset.iconKey = key;
		root.setAttribute('role', 'option');
		const icon = document.createElement('div');
		icon.className = 'xfdesktop-cell-icon';
		const image = document.createElement('img');
		image.alt = '';
		image.draggable = false;
		image.loading = 'lazy';
		image.decoding = 'async';
		const iconSize = this.remote.view.iconSize;
		Object.assign(image.style, {
			position: 'absolute', left: '0px', top: '0px',
			width: iconSize + 'px', height: iconSize + 'px',
			flexShrink: '0', objectFit: 'contain', visibility: 'hidden',
		});
		icon.append(image);
		const makeOverlay = (effect: 'insensitive' | 'selected' | 'prelit'): readonly [typeof effect, HTMLElement] => {
			const overlay = document.createElement('div');
			overlay.className = 'xfdesktop-icon-effect ' + effect;
			overlay.hidden = true;
			icon.append(overlay);
			return [effect, overlay] as const;
		};
		const overlays = [makeOverlay('insensitive'), makeOverlay('selected'), makeOverlay('prelit')] as const;
		const label = document.createElement('div');
		const text = document.createElement('span');
		label.append(text);
		root.append(icon, label);
		for (const node of [icon, label]) Object.assign(node.style, { position: 'absolute', boxSizing: 'border-box' });
		this.element.append(root);
		cell = { root, icon, image, overlays, label, text, lastSig: '' };
		this.cells.set(key, cell);
		return cell;
	}

	// The draw handler: paints xfdesktop_icon_view_draw's list.
	private paint(): void {
		const list = this.remote.view.draw();
		const seen = new Set<string>();
		const draggable = this.sourceActions !== 0;
		const focused = this.hasFocus();
		list.items.forEach((drawn, index) => {
			if (drawn.key === null) return;
			seen.add(drawn.key);
			const cell = this.cell(drawn.key);
			const row = this.remote.view.model?.row(drawn.key);
			const ariaLabel = row?.label ?? '';
			const icon = drawn.icon;
			const raster = icon ? this.rasterForSurface(icon.surface) : null;
			const sig = JSON.stringify([index, drawn.selected, ariaLabel, draggable, focused, icon, raster, drawn.iconSlot, drawn.label]);
			if (cell.lastSig === sig) return;
			cell.lastSig = sig;
			cell.root.style.zIndex = String(index + 1);
			cell.root.setAttribute('aria-selected', String(drawn.selected));
			cell.root.setAttribute('aria-label', ariaLabel);
			cell.icon.draggable = draggable;
			if (icon) {
				cell.icon.hidden = false;
				Object.assign(cell.icon.style, { left: icon.clip.x + 'px', top: icon.clip.y + 'px', width: icon.clip.width + 'px', height: icon.clip.height + 'px', overflow: 'hidden' });
				cell.image.dataset.sourceUrl = icon.surface.url;
				const url = raster ?? icon.surface.url;
				if (url) {
					if (cell.image.getAttribute('src') !== url) cell.image.src = url;
					cell.image.style.visibility = '';
				} else {
					cell.image.removeAttribute('src');
					cell.image.style.visibility = 'hidden';
				}
				Object.assign(cell.image.style, {
					position: 'absolute', left: (icon.rect.x - icon.clip.x) + 'px', top: (icon.rect.y - icon.clip.y) + 'px',
					width: icon.surface.width + 'px', height: icon.surface.height + 'px',
					flexShrink: '0', objectFit: 'contain',
					opacity: String(raster ? 1 : icon.surface.opacity),
				});
				// update_icon_surface_for_state: multiply by the insensitive
				// color, 40% of the active color atop, color dodge by 0.2 gray,
				// each masked by the icon's own alpha.
				for (const [effect, overlay] of cell.overlays) {
					const on = !raster && icon.surface.effects[effect];
					overlay.hidden = !on;
					if (!on) continue;
					const mask = 'url("' + icon.surface.url.replace(/"/g, '%22') + '")';
					Object.assign(overlay.style, {
						position: 'absolute', left: cell.image.style.left, top: cell.image.style.top, width: cell.image.style.width, height: cell.image.style.height,
						pointerEvents: 'none', maskImage: mask, maskSize: '100% 100%', webkitMaskImage: mask, webkitMaskSize: '100% 100%',
						backgroundColor: effect === 'insensitive' ? 'var(--xfdesktop-insensitive-color, GrayText)'
							: effect === 'selected' ? 'var(--xfdesktop-active-color, Highlight)' : 'rgb(51, 51, 51)',
						opacity: effect === 'selected' ? '0.4' : '1',
						mixBlendMode: effect === 'insensitive' ? 'multiply' : effect === 'prelit' ? 'color-dodge' : 'normal',
					});
				}
			} else if (drawn.iconSlot) {
				// Pre-allocate the exact iconSize x iconSize slot box while the
				// icon image is still resolving so labels and grid positions never shift.
				const slot = drawn.iconSlot;
				cell.icon.hidden = false;
				Object.assign(cell.icon.style, { left: slot.x + 'px', top: slot.y + 'px', width: slot.width + 'px', height: slot.height + 'px', overflow: 'hidden' });
				delete cell.image.dataset.sourceUrl;
				cell.image.removeAttribute('src');
				Object.assign(cell.image.style, {
					position: 'absolute', left: '0px', top: '0px',
					width: slot.width + 'px', height: slot.height + 'px',
					flexShrink: '0', objectFit: 'contain', visibility: 'hidden', opacity: '1',
				});
				for (const [, overlay] of cell.overlays) overlay.hidden = true;
			} else {
				cell.icon.hidden = true;
			}
			const label = drawn.label;
			cell.label.hidden = label === null;
			cell.label.draggable = draggable;
			if (label) this.paintLabel(cell.label, cell.text, label, focused);
		});
		for (const [key, cell] of this.cells) {
			if (seen.has(key)) continue;
			cell.root.remove();
			this.cells.delete(key);
		}
		const band = this.decorations.band, highlight = this.decorations.highlight;
		band.hidden = list.rubberBand === null;
		if (list.rubberBand) Object.assign(band.style, { left: list.rubberBand.x + 'px', top: list.rubberBand.y + 'px', width: list.rubberBand.width + 'px', height: list.rubberBand.height + 'px' });
		highlight.hidden = list.highlight === null;
		if (list.highlight) Object.assign(highlight.style, { left: list.highlight.x + 'px', top: list.highlight.y + 'px', width: list.highlight.width + 'px', height: list.highlight.height + 'px' });
	}

	// xfdesktop_cell_renderer_icon_label_render's background, frame, focus
	// and layout, as one box with the layout inside its padding.
	private paintLabel(node: HTMLElement, text: HTMLElement, render: XfdesktopIconLabelRender, focused: boolean): void {
		const flags = render.flags;
		node.className = 'g-XfdesktopIconView view cell label';
		node.classList.toggle('selected', (flags & GtkCellRendererState.Selected) !== 0);
		node.classList.toggle('prelight', (flags & GtkCellRendererState.Prelit) !== 0);
		node.classList.toggle('insensitive', (flags & GtkCellRendererState.Insensitive) !== 0);
		node.classList.toggle('backdrop', !focused);
		const { box, layout } = render;
		const xpad = render.layoutX - box.x, ypad = render.layoutY - box.y;
		Object.assign(node.style, {
			left: box.x + 'px', top: box.y + 'px', width: box.width + 'px', height: box.height + 'px',
			padding: ypad + 'px ' + xpad + 'px', overflow: 'hidden',
			outline: render.focus ? '1px dotted currentColor' : '', outlineOffset: render.focus ? '-1px' : '',
			fontSize: layout.fontSize === null ? '' : layout.fontSize / PANGO_SCALE + 'pt',
		});
		const attributes = layout.attributes;
		const fg = attributes.foreground;
		const lines = layout.ellipsize !== 'none' && layout.height >= 0 ? Math.max(1, Math.floor(layout.height / PANGO_SCALE / (this.measurer.lineHeight(layout.fontSize) || 16))) : 0;
		text.textContent = layout.text;
		Object.assign(text.style, {
			display: '-webkit-box', webkitBoxOrient: 'vertical', overflow: 'hidden',
			width: layout.width < 0 ? 'max-content' : layout.width / PANGO_SCALE + 'px',
			whiteSpace: 'pre-wrap', overflowWrap: layout.wrap === 'word' ? 'normal' : 'anywhere',
			wordBreak: layout.wrap === 'char' ? 'break-all' : 'normal', hyphens: attributes.insertHyphens === false ? 'manual' : 'auto',
			textAlign: layout.alignment, textOverflow: 'ellipsis',
			webkitLineClamp: lines ? String(lines) : 'unset',
			textDecoration: attributes.underline === 'single' ? 'underline' : '',
			color: fg ? 'rgba(' + fg.map(value => value / 65535 * 255).join(',') + ',' + (attributes.foregroundAlpha ?? 65535) / 65535 + ')' : '',
		});
	}

	dispose(): void {
		this.abort.abort();
		this.hideTooltip();
		this.setLabelBgCss(null);
		this.remote.view.unrealize();
		this.remote.dispose();
		this.measurer.dispose();
		this.icons.clear();
		this.fallbackSizes.clear();
		this.rasters.clear();
		this.element.remove();
	}
}

/** Routes ICON_VIEW_MESSAGE payloads to the view-side widgets. */
export class XfdesktopIconViewHost {
	private readonly views = new Map<string, XfdesktopIconViewDom>();

	constructor(private readonly owner: XfdesktopIconViewDomOwner) {}

	receive(message: IconViewToView): XfdesktopIconViewDom | undefined {
		if (message.kind === 'new') {
			const view = new XfdesktopIconViewDom(this.owner, message.id, message.monitorId, message.properties);
			this.views.set(message.id, view);
			return view;
		}
		const view = this.views.get(message.id);
		if (!view) return undefined;
		if (message.kind === 'destroy') {
			view.dispose();
			this.views.delete(message.id);
			return undefined;
		}
		view.remote.receive(message);
		view.queueDraw();
		return view;
	}

	/** The widgets on a monitor, newest last (the holder mounts the newest). */
	forMonitor(monitorId: string): XfdesktopIconViewDom[] {
		return [...this.views.values()].filter(view => view.monitorId === monitorId);
	}

	styleUpdated(): void {
		for (const view of this.views.values()) view.styleUpdated();
	}

	dispose(): void {
		for (const view of this.views.values()) view.dispose();
		this.views.clear();
	}
}
