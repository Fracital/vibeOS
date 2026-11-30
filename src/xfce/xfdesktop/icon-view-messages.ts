// Structured-clone messages between the worker-side XfdesktopIconViewProxy
// and the view-side XfdesktopIconView widget. Both directions travel as one
// ProgramMessage type, ICON_VIEW_MESSAGE, so the integrator routes a single
// type in xfdesktop.worker.ts and xfdesktop.view.ts.
import type {
	GtkSelectionMode, GtkSortType, GtkTargetEntry, XfdesktopDragContextData, XfdesktopIconViewRow,
} from './xfdesktop-icon-view-handle.ts';

import type { IconViewTooltip } from './xfdesktop-icon-view.ts';

export const ICON_VIEW_MESSAGE = 'xfdesktop-icon-view';

/** Widget properties the proxy forwards (set_property names). */
export type IconViewForwardedProperty =
	| 'pixbuf-column' | 'icon-opacity-column' | 'text-column' | 'search-column' | 'sort-priority-column'
	| 'tooltip-icon-column' | 'tooltip-text-column' | 'row-column' | 'col-column'
	| 'icon-size' | 'icon-font-size' | 'icon-font-size-set' | 'icon-center-text'
	| 'icon-label-fg-color' | 'icon-label-fg-color-set' | 'icon-label-bg-color' | 'icon-label-bg-color-set'
	| 'single-click' | 'single-click-underline-hover' | 'gravity' | 'show-tooltips';

/** Public API calls that change view state, by upstream function. */
export type IconViewCall =
	| { method: 'setSelectionMode'; mode: GtkSelectionMode }
	| { method: 'selectItem'; key: string }
	| { method: 'unselectItem'; key: string }
	| { method: 'selectAll' }
	| { method: 'unselectAll' }
	| { method: 'toggleCursor' }
	| { method: 'setItemSensitive'; key: string; sensitive: boolean }
	| { method: 'sortIcons'; sortType: GtkSortType }
	| { method: 'drawHighlight'; row: number; col: number }
	| { method: 'unsetHighlight' }
	| { method: 'enableDragSource'; startButtonMask: number; targets: GtkTargetEntry[]; actions: number }
	| { method: 'enableDragDest'; targets: GtkTargetEntry[]; actions: number }
	| { method: 'unsetDragSource' }
	| { method: 'unsetDragDest' }
	| { method: 'gtkDragDestUnset' }
	/** xfconf DESKTOP_ICONS_TOOLTIP_SIZE_PROP, read and watched by the proxy. */
	| { method: 'setTooltipIconSizeXfconf'; value: number };

/** What a worker drag handler did, applied by the view in order. */
export type IconViewDragOp =
	| { op: 'status'; action: number; time: number }
	| { op: 'finish'; success: boolean; del: boolean; time: number }
	| { op: 'get-data'; target: string; time: number };

export type IconViewToView =
	| { kind: 'new'; id: string; monitorId: string; properties: Partial<Record<IconViewForwardedProperty, unknown>> }
	| { kind: 'destroy'; id: string }
	| { kind: 'set-property'; id: string; name: IconViewForwardedProperty; value: unknown }
	| { kind: 'set-model'; id: string; rows: XfdesktopIconViewRow[] | null }
	| { kind: 'row-inserted'; id: string; index: number; row: XfdesktopIconViewRow }
	| { kind: 'row-changed'; id: string; index: number; row: XfdesktopIconViewRow }
	| { kind: 'row-deleted'; id: string; index: number }
	| { kind: 'call'; id: string; call: IconViewCall }
	/** The worker handlers' answer to a drag signal (see IconViewToWorker drag). */
	| { kind: 'drag-reply'; id: string; serial: number; handled: boolean; ops: IconViewDragOp[] }
	/** A GIO query or transfer finished after the synchronous signal reply. */
	| { kind: 'drag-op'; id: string; dragId: number; op: IconViewDragOp }
	/** drag-data-get results for the source's foreign targets. */
	| { kind: 'drag-source-data'; id: string; serial: number; data: Record<string, string | null> }
	| { kind: 'tooltip-reply'; id: string; serial: number; tooltip: IconViewTooltip | null };

/** The widget state the handle's synchronous getters answer from. */
export interface IconViewMirrorState {
	revision: number;
	nrows: number;
	ncols: number;
	xmargin: number;
	ymargin: number;
	xspacing: number;
	yspacing: number;
	slotSize: number;
	gravity: number;
	selectionMode: GtkSelectionMode;
	/** Placed items in model order. */
	items: Array<{ key: string; row: number; col: number; placed: boolean }>;
	/** selected_items order: newest selection first. */
	selected: string[];
	cursor: { key: string; row: number; col: number } | null;
	/** style properties as style_updated read them. */
	style: { cellSpacing: number; cellPadding: number; cellTextWidthProportion: number; labelRadius: number; tooltipSize: number };
}

export type IconViewSignalName =
	| 'icon-selection-changed' | 'icon-activated' | 'icon-moved' | 'start-grid-resize' | 'end-grid-resize';

export type IconViewDragSignal = 'drag-motion' | 'drag-drop' | 'drag-leave' | 'drag-data-received' | 'drag-data-get';

export type IconViewToWorker =
	| { kind: 'state'; id: string; state: IconViewMirrorState }
	/**
	 * A widget signal, sent after the state it was emitted in. icon-moved
	 * carries [sourceIconViewId, sourceKey, destRow, destCol];
	 * start-grid-resize [newRows, newCols].
	 */
	| { kind: 'signal'; id: string; name: IconViewSignalName; args: unknown[] }
	| { kind: 'tooltip-query'; id: string; serial: number; key: string; x: number; y: number; keyboard: boolean }
	/**
	 * A GtkWidget drag signal for the worker handlers. The worker answers
	 * drag-motion and drag-drop with drag-reply (handled = some handler
	 * returned true); the others get a reply carrying only ops.
	 */
	| {
		kind: 'drag'; id: string; serial: number; signal: IconViewDragSignal; context: XfdesktopDragContextData;
		x: number; y: number; time: number;
		/** drag-data-received: the selection; drag-data-get: the targets wanted. */
		selection?: { target: string; data: string | null; iconList?: { sourceIconViewId: string; draggedIcons: string[] } };
		info?: number;
		targets?: string[];
	};
