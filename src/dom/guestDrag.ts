// Internal drag token shared by the File Manager and desktop icon layer.
// Never expose guest paths to the host clipboard or an untrusted web app.
import { guestTransferPaths } from './guestClipboard';

const dragType = 'application/x-vibeos-guest-transfer';
interface DraggingFiles {
	token: string;
	paths: string[];
}

let dragging: DraggingFiles | null = null;

export const beginGuestDrag = (event: DragEvent, paths: string[]): void => {
	if (!event.dataTransfer || paths.length === 0) return;
	const token = crypto.randomUUID();
	dragging = { token, paths: [...paths] };
	event.dataTransfer.setData(dragType, token);
	event.dataTransfer.effectAllowed = 'copyMove';
};

export const endGuestDrag = (): void => {
	dragging = null;
};

export const isGuestDrag = (event: DragEvent): boolean =>
	!!dragging && !!event.dataTransfer && Array.from(event.dataTransfer.types).includes(dragType);

export const guestDragEffect = (event: DragEvent): 'copy' | 'move' =>
	event.ctrlKey || event.metaKey ? 'copy' : 'move';

export const dropGuestFiles = async (event: DragEvent, destinationDirectory: string): Promise<string[]> => {
	const data = dragging;
	if (!data || !event.dataTransfer || event.dataTransfer.getData(dragType) !== data.token)
		throw Error('This drag was not started by the vibeOS file manager');
	const operation = guestDragEffect(event);
	endGuestDrag();
	return guestTransferPaths(data.paths, destinationDirectory, operation === 'move');
};
