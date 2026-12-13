// Thunar 4.21.7 c5787ce8: thunar-dnd.c live drag-and-drop controller.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Bridges HTML5 DragEvent (text/uri-list + application/x-thunar-uris) to
// Thunar's DragAction semantics and worker transfer/execute requests.
import { DragAction } from './thunar-file';

export const THUNAR_DND_MIME = 'application/x-thunar-uris';
export const URI_LIST_MIME = 'text/uri-list';

export type DropTransferAction = 'copy' | 'move' | 'link';

export interface DropFilesPayload {
	sources: string[];
	targetUri: string;
	action: DropTransferAction;
}

export interface DropModifierState {
	ctrlKey?: boolean;
	shiftKey?: boolean;
	altKey?: boolean;
	metaKey?: boolean;
}

export function formatDropUriList(uris: readonly string[]): string {
	return uris.filter(Boolean).join('\r\n');
}

export function parseDropUriList(raw: string): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith('#')) continue;
		if (!seen.has(trimmed)) {
			seen.add(trimmed);
			out.push(trimmed);
		}
	}
	return out;
}

export function extractDropUris(dt: DataTransfer | null | undefined): string[] {
	if (!dt) return [];
	const custom = dt.getData(THUNAR_DND_MIME);
	if (custom) {
		try {
			const parsed = JSON.parse(custom);
			if (Array.isArray(parsed)) {
				return parsed.filter((item): item is string => typeof item === 'string' && item.length > 0);
			}
		} catch {
			// Fall back to text/uri-list parsing below.
		}
	}
	const uriList = dt.getData(URI_LIST_MIME) || dt.getData('text/plain');
	return uriList ? parseDropUriList(uriList) : [];
}

// Resolve GTK/Thunar drag modifiers to an explicit transfer action:
// Ctrl+Shift -> link, Ctrl -> copy, default -> move (or copy if cross-fs).
export function resolveDropAction(
	modifiers: DropModifierState,
	sameFilesystem = true,
): { action: DropTransferAction; gdkAction: number } {
	if (modifiers.ctrlKey && modifiers.shiftKey) {
		return { action: 'link', gdkAction: DragAction.Link };
	}
	if (modifiers.ctrlKey) {
		return { action: 'copy', gdkAction: DragAction.Copy };
	}
	if (!sameFilesystem) {
		return { action: 'copy', gdkAction: DragAction.Copy };
	}
	return { action: 'move', gdkAction: DragAction.Move };
}

export function dropEffectForAction(action: DropTransferAction): 'copy' | 'move' | 'link' {
	return action;
}

export interface ViewDndHost {
	readonly container: HTMLElement;
	readonly dropSurface: HTMLElement;
	itemFromEvent(target: EventTarget | null): { element: HTMLElement; uri: string; directory: boolean } | undefined;
	getSelectedUris(): string[];
	getCurrentDirectoryUri(): string | null;
	onDrop(payload: DropFilesPayload): void;
}

export function attachViewDndController(host: ViewDndHost): () => void {
	let activeDragUris: string[] = [];
	let highlightedItem: HTMLElement | null = null;

	const clearHighlights = (): void => {
		if (highlightedItem) {
			highlightedItem.classList.remove('drop-target');
			highlightedItem = null;
		}
		host.dropSurface.classList.remove('drop-active');
	};

	const onDragStart = (event: DragEvent): void => {
		const item = host.itemFromEvent(event.target);
		if (!item) return;
		const selected = host.getSelectedUris();
		const uris = selected.includes(item.uri) ? selected : [item.uri];
		activeDragUris = uris;
		if (event.dataTransfer) {
			event.dataTransfer.effectAllowed = 'copyMoveLink';
			try { event.dataTransfer.setData(THUNAR_DND_MIME, JSON.stringify(uris)); } catch {}
			try { event.dataTransfer.setData(URI_LIST_MIME, formatDropUriList(uris)); } catch {}
			try { event.dataTransfer.setData('text/plain', formatDropUriList(uris)); } catch {}
		}
	};

	const resolveTarget = (event: DragEvent): { targetUri: string; itemElement: HTMLElement | null } | null => {
		const item = host.itemFromEvent(event.target);
		if (item && item.directory) {
			return { targetUri: item.uri, itemElement: item.element };
		}
		const dirUri = host.getCurrentDirectoryUri();
		if (dirUri) {
			return { targetUri: dirUri, itemElement: null };
		}
		return null;
	};

	const onDragOver = (event: DragEvent): void => {
		const target = resolveTarget(event);
		if (!target) {
			clearHighlights();
			return;
		}
		const sources = activeDragUris.length ? activeDragUris : extractDropUris(event.dataTransfer);
		if (sources.includes(target.targetUri)) {
			clearHighlights();
			return;
		}
		event.preventDefault();
		const { action } = resolveDropAction(event);
		if (event.dataTransfer) {
			event.dataTransfer.dropEffect = dropEffectForAction(action);
		}
		if (target.itemElement) {
			if (highlightedItem !== target.itemElement) {
				highlightedItem?.classList.remove('drop-target');
				highlightedItem = target.itemElement;
				highlightedItem.classList.add('drop-target');
			}
			host.dropSurface.classList.remove('drop-active');
		} else {
			if (highlightedItem) {
				highlightedItem.classList.remove('drop-target');
				highlightedItem = null;
			}
			host.dropSurface.classList.add('drop-active');
		}
	};

	const onDragLeave = (event: DragEvent): void => {
		const related = event.relatedTarget;
		if (related instanceof Node && host.container.contains(related)) return;
		clearHighlights();
	};

	const onDrop = (event: DragEvent): void => {
		const target = resolveTarget(event);
		clearHighlights();
		if (!target) return;
		const sources = extractDropUris(event.dataTransfer);
		const finalSources = sources.length ? sources : activeDragUris;
		activeDragUris = [];
		if (!finalSources.length || finalSources.includes(target.targetUri)) return;
		event.preventDefault();
		const { action } = resolveDropAction(event);
		host.onDrop({ sources: finalSources, targetUri: target.targetUri, action });
	};

	const onDragEnd = (): void => {
		activeDragUris = [];
		clearHighlights();
	};

	host.container.addEventListener('dragstart', onDragStart);
	host.container.addEventListener('dragover', onDragOver);
	host.container.addEventListener('dragleave', onDragLeave);
	host.container.addEventListener('drop', onDrop);
	host.container.addEventListener('dragend', onDragEnd);

	return () => {
		clearHighlights();
		host.container.removeEventListener('dragstart', onDragStart);
		host.container.removeEventListener('dragover', onDragOver);
		host.container.removeEventListener('dragleave', onDragLeave);
		host.container.removeEventListener('drop', onDrop);
		host.container.removeEventListener('dragend', onDragEnd);
	};
}
