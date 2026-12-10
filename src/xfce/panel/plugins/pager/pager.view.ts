// xfce4-panel e801d6e2, plugins/pager/pager-buttons.c and pager.c.
// Interactive XFCE mini-map workspace switcher (miniature-view) and
// workspace button grid fallback.
import { GtkGrid, GtkToggleButton, GtkLabel } from '../../../../vgtk/index.ts';
import { activeButtons, blockButtonPress, rebuildIdle } from './pager-buttons.ts';
import type { PagerState, PagerWindowRect } from './pager.ts';

const MINIATURE_STYLE_ATTR = 'data-vgtk-pager-miniature';

function ensureMiniatureStyles(): void {
	if (typeof document === 'undefined' || !document.head) return;
	if (document.head.querySelector(`style[${MINIATURE_STYLE_ATTR}]`)) return;
	const style = document.createElement('style');
	style.setAttribute(MINIATURE_STYLE_ATTR, '1');
	style.textContent = `
		.pager.vgtk-pager-miniature {
			display: flex;
			align-items: center;
			justify-content: center;
			padding: 0 3px;
			box-sizing: border-box;
			user-select: none;
		}
		.vgtk-pager-mini-grid {
			display: grid;
			gap: 2px;
			align-items: center;
			justify-items: center;
			box-sizing: border-box;
		}
		.vgtk-pager-ws {
			position: relative;
			box-sizing: border-box;
			background: rgba(255, 255, 255, 0.06);
			border: 1px solid rgba(255, 255, 255, 0.16);
			border-radius: 1px;
			overflow: hidden;
			cursor: default;
			transition: border-color 80ms ease, background-color 80ms ease;
		}
		.vgtk-pager-ws:hover {
			border-color: rgba(82, 148, 226, 0.65);
			background: rgba(82, 148, 226, 0.14);
		}
		.vgtk-pager-ws.active {
			border-color: #5294e2;
			background: rgba(82, 148, 226, 0.28);
			box-shadow: inset 0 0 0 1px rgba(82, 148, 226, 0.35);
		}
		.vgtk-pager-ws.drop-target {
			border-color: #5294e2;
			background: rgba(82, 148, 226, 0.42);
			box-shadow: inset 0 0 0 1px #5294e2;
		}
		.vgtk-pager-win {
			position: absolute;
			box-sizing: border-box;
			min-width: 4px;
			min-height: 3px;
			background: rgba(211, 218, 227, 0.55);
			border: 1px solid rgba(255, 255, 255, 0.65);
			border-radius: 1px;
			cursor: default;
		}
		.vgtk-pager-win.active {
			background: #5294e2;
			border-color: #88baf0;
		}
		.vgtk-pager-win.dragging {
			opacity: 0.28;
		}
		.vgtk-pager-drag-ghost {
			position: fixed;
			pointer-events: none;
			z-index: 99999;
			box-sizing: border-box;
			background: rgba(82, 148, 226, 0.85);
			border: 1px solid #ffffff;
			border-radius: 1px;
			box-shadow: 0 2px 6px rgba(0, 0, 0, 0.45);
		}
	`;
	document.head.append(style);
}

class WorkspaceButton extends GtkToggleButton {
	private blocked = false;
	private updating = false;
	constructor(active: boolean, toggled: () => void) {
		super({ visible: true, active, relief: 'none' });
		this.addCssClass('panel-convenience-button');
		// pager_buttons_button_press_event returns TRUE, so GtkButton never
		// sees the press and the click does not toggle
		this.connect('button-press-event', (_, event: PointerEvent) => {
			this.blocked = blockButtonPress(event.button + 1, event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey, this.getActive());
			return false;
		});
		this.setDefaultHandler('clicked', () => {
			const blocked = this.blocked;
			this.blocked = false;
			if (!blocked) this.toggle();
		}, 'first');
		this.connect('toggled', () => {
			if (!this.updating && this.getActive()) toggled();
		});
	}
	// pager_buttons_screen_workspace_changed sets each button's state
	updateActiveState(active: boolean): void {
		this.updating = true;
		try { this.setActiveInternal(active); } finally { this.updating = false; }
	}
}

export class PagerView extends GtkGrid {
	private buttons: WorkspaceButton[] = [];
	private shape = '';
	private miniGrid?: HTMLDivElement;
	private wsCells = new Map<number, HTMLDivElement>();
	private wsWindows = new Map<number, Map<string, { el: HTMLDivElement; win: PagerWindowRect; screenW: number; screenH: number }>>();
	private miniLayoutKey = '';
	private preferredWidth = 0;
	private preferredHeight = 0;
	private miniatureActive = false;
	private lastWheelAt = 0;
	private activeDragCleanup?: () => void;

	constructor(private readonly mode: number, private readonly size: number,
		private readonly send: (event: string, value: number | string) => void) {
		// pager_buttons_init: homogeneous rows and columns keep small
		// panels from allocating outside the panel size
		super({ visible: true, 'row-homogeneous': true, 'column-homogeneous': true });
		this.addCssClass('pager');
		// pager_plugin_scroll_event handles every scroll on the plugin
		this.element.addEventListener('wheel', e => {
			const direction = e.deltaY < 0 ? -1 : e.deltaY > 0 ? 1 : e.deltaX < 0 ? -1 : e.deltaX > 0 ? 1 : 0;
			if (direction) {
				const now = performance.now();
				if (now - this.lastWheelAt >= 100) {
					this.lastWheelAt = now;
					this.send('scroll', direction);
				}
			}
			e.preventDefault();
		}, { passive: false });
	}

	update(state: PagerState): boolean {
		if (state.miniatureView !== false) {
			return this.updateMiniature(state);
		}
		return this.updateButtons(state);
	}

	private updateButtons(state: PagerState): boolean {
		let layoutChanged = false;
		if (this.miniatureActive) {
			this.activeDragCleanup?.();
			this.miniGrid?.remove();
			this.miniGrid = undefined;
			this.wsCells.clear();
			this.wsWindows.clear();
			this.miniLayoutKey = '';
			this.miniatureActive = false;
			this.element.classList.remove('vgtk-pager-miniature');
			this.shape = '';
			layoutChanged = true;
		}
		const vertical = this.mode === 1;
		const layout = rebuildIdle(state, vertical);
		const shape = JSON.stringify(layout.map(({ active: _, ...b }) => b));
		if (shape === this.shape) {
			activeButtons(state).forEach((active, n) => this.buttons[n]?.updateActiveState(active));
			return layoutChanged;
		}
		this.shape = shape;
		for (const widget of this.getChildren()) widget.destroy();
		this.buttons = [];
		for (const item of layout) {
			const button = new WorkspaceButton(item.active, () => this.send('workspace', item.id));
			button.add(new GtkLabel({ visible: true, label: item.label, angle: vertical ? 270 : 0 }));
			this.attach(button, item.left, item.top);
			this.buttons.push(button);
		}
		return true;
	}

	private updateMiniature(state: PagerState): boolean {
		ensureMiniatureStyles();
		let layoutChanged = false;
		if (!this.miniatureActive) {
			for (const widget of this.getChildren()) widget.destroy();
			this.buttons = [];
			this.shape = '';
			this.miniatureActive = true;
			this.element.classList.add('vgtk-pager-miniature');
			layoutChanged = true;
		}
		const vertical = this.mode === 1;
		const layout = rebuildIdle(state, vertical);
		const screenW = Math.max(1, state.screenWidth ?? 1280);
		const screenH = Math.max(1, state.screenHeight ?? 720);
		const aspect = Math.max(0.8, Math.min(2.4, screenW / screenH));
		const maxCol = layout.reduce((m, item) => Math.max(m, item.left), 0) + 1;
		const maxRow = layout.reduce((m, item) => Math.max(m, item.top), 0) + 1;
		const gap = 2;
		let cellW: number;
		let cellH: number;
		if (this.mode === 0) {
			cellH = Math.max(14, Math.min(22, Math.floor((this.size - 4 - (maxRow - 1) * gap) / maxRow)));
			cellW = Math.max(28, Math.min(40, Math.round(cellH * aspect)));
		} else {
			cellW = Math.max(24, Math.min(40, Math.floor((this.size - 4 - (maxCol - 1) * gap) / maxCol)));
			cellH = Math.max(14, Math.min(24, Math.round(cellW / aspect)));
		}
		const nextW = maxCol * cellW + Math.max(0, maxCol - 1) * gap + 6;
		const nextH = maxRow * cellH + Math.max(0, maxRow - 1) * gap + 4;
		if (nextW !== this.preferredWidth || nextH !== this.preferredHeight) {
			this.preferredWidth = nextW;
			this.preferredHeight = nextH;
			layoutChanged = true;
		}

		if (!this.miniGrid) {
			this.miniGrid = document.createElement('div');
			this.miniGrid.className = 'vgtk-pager-mini-grid';
			this.element.append(this.miniGrid);
			layoutChanged = true;
		}
		const layoutKey = `${maxCol}x${maxRow}:${cellW}x${cellH}:` + layout.map(item => `${item.id}@${item.left},${item.top}:${item.label}`).join('|');
		if (layoutKey !== this.miniLayoutKey) {
			this.miniLayoutKey = layoutKey;
			layoutChanged = true;
			this.miniGrid.style.gridTemplateColumns = `repeat(${maxCol}, ${cellW}px)`;
			this.miniGrid.style.gridTemplateRows = `repeat(${maxRow}, ${cellH}px)`;
			this.miniGrid.innerHTML = '';
			this.wsCells.clear();
			this.wsWindows.clear();
			for (const item of layout) {
				const cell = document.createElement('div');
				cell.className = 'vgtk-pager-ws' + (item.active ? ' active' : '');
				cell.dataset.workspaceId = String(item.id);
				cell.title = item.label;
				cell.style.width = `${cellW}px`;
				cell.style.height = `${cellH}px`;
				cell.style.gridColumn = String(item.left + 1);
				cell.style.gridRow = String(item.top + 1);
				cell.addEventListener('click', () => this.send('workspace', item.id));
				this.wsCells.set(item.id, cell);
				this.wsWindows.set(item.id, new Map());
				this.miniGrid.append(cell);
			}
		}

		const windows = state.windows ?? [];
		for (const item of layout) {
			const cell = this.wsCells.get(item.id);
			const winMap = this.wsWindows.get(item.id);
			if (!cell || !winMap) continue;
			cell.classList.toggle('active', item.active);
			const liveIds = new Set<string>();
			for (const win of windows) {
				if (!win.sticky && win.workspace !== item.id) continue;
				liveIds.add(win.id);
				const leftPct = Math.max(0, Math.min(94, (win.x / screenW) * 100));
				const topPct = Math.max(0, Math.min(90, (win.y / screenH) * 100));
				const widthPct = Math.max(10, Math.min(100 - leftPct, (win.width / screenW) * 100));
				const heightPct = Math.max(12, Math.min(100 - topPct, (win.height / screenH) * 100));
				let entry = winMap.get(win.id);
				if (!entry) {
					const rect = document.createElement('div');
					rect.className = 'vgtk-pager-win';
					rect.dataset.windowId = win.id;
					entry = { el: rect, win, screenW, screenH };
					const currentEntry = entry;
					rect.addEventListener('pointerdown', (event) => {
						if (event.button !== 0) return;
						event.stopPropagation();
						event.preventDefault();
						this.startWindowDrag(event, currentEntry.el, currentEntry.win, item.id, currentEntry.screenW, currentEntry.screenH);
					});
					winMap.set(win.id, entry);
					cell.append(rect);
				} else {
					entry.win = win;
					entry.screenW = screenW;
					entry.screenH = screenH;
				}
				const rect = entry.el;
				rect.classList.toggle('active', win.active);
				if (rect.title !== win.title) rect.title = win.title;
				const leftStr = `${leftPct}%`;
				const topStr = `${topPct}%`;
				const widthStr = `${widthPct}%`;
				const heightStr = `${heightPct}%`;
				if (rect.style.left !== leftStr) rect.style.left = leftStr;
				if (rect.style.top !== topStr) rect.style.top = topStr;
				if (rect.style.width !== widthStr) rect.style.width = widthStr;
				if (rect.style.height !== heightStr) rect.style.height = heightStr;
			}
			for (const [id, entry] of winMap) {
				if (liveIds.has(id)) continue;
				entry.el.remove();
				winMap.delete(id);
			}
		}
		return layoutChanged;
	}

	private startWindowDrag(
		downEvent: PointerEvent,
		sourceEl: HTMLDivElement,
		win: PagerWindowRect,
		sourceWorkspaceId: number,
		screenW: number,
		screenH: number
	): void {
		this.activeDragCleanup?.();
		const startX = downEvent.clientX;
		const startY = downEvent.clientY;
		const sourceRect = sourceEl.getBoundingClientRect();
		const grabOffsetX = startX - sourceRect.left;
		const grabOffsetY = startY - sourceRect.top;
		let dragging = false;
		let ghost: HTMLDivElement | null = null;
		let hoveredCell: HTMLDivElement | null = null;

		const findCellAt = (clientX: number, clientY: number): { id: number; cell: HTMLDivElement } | null => {
			for (const [id, cell] of this.wsCells) {
				const r = cell.getBoundingClientRect();
				if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
					return { id, cell };
				}
			}
			return null;
		};

		const cleanup = (): void => {
			window.removeEventListener('pointermove', onMove, true);
			window.removeEventListener('pointerup', onEnd, true);
			window.removeEventListener('pointercancel', onEnd, true);
			sourceEl.classList.remove('dragging');
			hoveredCell?.classList.remove('drop-target');
			hoveredCell = null;
			ghost?.remove();
			ghost = null;
			if (this.activeDragCleanup === cleanup) this.activeDragCleanup = undefined;
		};

		const onMove = (event: PointerEvent): void => {
			const dx = event.clientX - startX;
			const dy = event.clientY - startY;
			if (!dragging && Math.hypot(dx, dy) < 3) return;
			if (!dragging) {
				dragging = true;
				sourceEl.classList.add('dragging');
				ghost = document.createElement('div');
				ghost.className = 'vgtk-pager-drag-ghost';
				ghost.style.width = `${Math.max(4, sourceRect.width)}px`;
				ghost.style.height = `${Math.max(3, sourceRect.height)}px`;
				document.body.append(ghost);
			}
			if (ghost) {
				ghost.style.left = `${event.clientX - grabOffsetX}px`;
				ghost.style.top = `${event.clientY - grabOffsetY}px`;
			}
			const hit = findCellAt(event.clientX, event.clientY);
			if (hoveredCell !== (hit?.cell ?? null)) {
				hoveredCell?.classList.remove('drop-target');
				hoveredCell = hit?.cell ?? null;
				hoveredCell?.classList.add('drop-target');
			}
		};

		const onEnd = (event: PointerEvent): void => {
			const wasDragging = dragging;
			const hit = wasDragging && event.type === 'pointerup' ? findCellAt(event.clientX, event.clientY) : null;
			const ghostLeft = event.clientX - grabOffsetX;
			const ghostTop = event.clientY - grabOffsetY;
			cleanup();
			if (!wasDragging) {
				if (event.type === 'pointerup') this.send('workspace', sourceWorkspaceId);
				return;
			}
			if (!hit) return;
			const cellRect = hit.cell.getBoundingClientRect();
			const relX = cellRect.width > 0 ? (ghostLeft - cellRect.left) / cellRect.width : 0;
			const relY = cellRect.height > 0 ? (ghostTop - cellRect.top) / cellRect.height : 0;
			const newX = Math.round(Math.max(0, Math.min(0.95, relX)) * screenW);
			const newY = Math.round(Math.max(0, Math.min(0.92, relY)) * screenH);
			this.send('move-window', JSON.stringify({
				id: win.id,
				workspace: hit.id,
				x: newX,
				y: newY,
			}));
		};

		this.activeDragCleanup = cleanup;
		window.addEventListener('pointermove', onMove, true);
		window.addEventListener('pointerup', onEnd, true);
		window.addEventListener('pointercancel', onEnd, true);
	}

	override destroy(): void {
		this.activeDragCleanup?.();
		this.wsCells.clear();
		super.destroy();
	}

	// pager_plugin_get_preferred_width/height: the panel size on the
	// cross axis, the grid's own request along the panel
	override getPreferredWidth() {
		if (this.mode !== 0) return { minimum: this.size, natural: this.size };
		if (this.miniatureActive && this.preferredWidth > 0) {
			return { minimum: this.preferredWidth, natural: this.preferredWidth };
		}
		return super.getPreferredWidth();
	}
	override getPreferredHeight() {
		if (this.mode === 0) return { minimum: this.size, natural: this.size };
		if (this.miniatureActive && this.preferredHeight > 0) {
			return { minimum: this.preferredHeight, natural: this.preferredHeight };
		}
		return super.getPreferredHeight();
	}
}
