// xfdesktop src/xfdesktop-icon-view.c, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// View side of XfdesktopIconView: one widget per monitor. DOM/CSS replaces
// upstream custom Cairo icon drawing; vgtk supplies image and label widgets.
import { GtkWidget, GtkImage } from '../../vgtk/index.ts';
import type { ActionIntent, DesktopBackdrop, DesktopFrame, DesktopIcon, DropIntent } from './messages.ts';
import { renderBackdrop } from './backdrop/view.ts';
import { IconSelection } from './icon-selection.ts';
import { XfdesktopIconLabel } from './icon-label.ts';
import { defaultIconCellStyle, rectangleContains, rectangleIntersects } from './icon-label-geometry.ts';
import { desktopRootMenu, fileContextMenu } from './menu.ts';
import { fileIconListToFileList, fileListFromString, fileListToUriArray } from './file-utils.ts';
import type { XfdesktopView } from './xfdesktop.view.ts';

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
	private backdrop?: DesktopBackdrop;
	private backdropGeometry = '';
	private backdropRender?: AbortController;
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
		const on = <K extends keyof HTMLElementEventMap>(name: K, callback: (event: HTMLElementEventMap[K]) => void) => {
			this.element.addEventListener(name, callback, { signal: this.abort.signal });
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
		this.applyBackdrop();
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
				const image = new GtkImage({ visible: true, 'pixel-size': iconSize, valign: 'center', src: icon.url });
				const label = new XfdesktopIconLabel(icon.label);
				widget.element.append(image.element, label.element);
				this.iconView.element.append(widget.element);
				cell = { widget, image, label, icon };
				this.cells.set(icon.id, cell);
			}
			cell.icon = icon;
			cell.image.setProperty('pixel-size', iconSize);
			if (cell.image.getProperty('src') !== icon.url) cell.image.setFromFile(icon.url);
			cell.image.element.style.opacity = String(icon.opacity);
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

	setBackdrop(backdrop: DesktopBackdrop): void {
		this.backdrop = backdrop;
		this.backdropGeometry = '';
		this.applyBackdrop();
	}

	private applyBackdrop(): void {
		if (!this.backdrop || !this.frame) return;
		const { monitor } = this.frame;
		const geometry = monitor.width + ':' + monitor.height + ':' + monitor.scale;
		if (this.backdropGeometry === geometry) return;
		this.backdropRender?.abort();
		const controller = new AbortController();
		this.backdropRender = controller;
		const backdrop = this.backdrop;
		this.backdropGeometry = geometry;
		void renderBackdrop(this.element, backdrop.frame, monitor.width, monitor.height, monitor.scale, controller.signal).then(() => {
			if (!controller.signal.aborted && this.backdrop === backdrop)
				this.owner.send('backdrop-ack', { monitorId: backdrop.monitorId, token: backdrop.token, revision: backdrop.frame.revision });
		});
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
		this.backdropRender?.abort();
		this.selection.cancelKeyboardNavigation();
		this.cancelBand();
		this.clearDropSlot();
		for (const cell of this.cells.values()) this.destroyCell(cell);
		this.cells.clear();
		this.iconView.destroy();
		this.element.remove();
	}
}
