// In-session file clipboard shared by the vibeOS desktop and File Manager.
// File operations retain guest paths; the shared selection also offers their text and URIs.
import * as fs from './fsPromises';
import { getKernel } from './kernel';
import { clipboardPage, guestFileOwner } from './clipboardPage';
import { clipboardStore } from './clipboardStore';

export interface GuestClipboardEntry {
	path: string;
	cut: boolean;
	paths?: string[];
}

interface StoredGuestClipboard {
	paths: string[];
	cut: boolean;
}

let current: StoredGuestClipboard | null = null;

export const guestClipboardGet = (): GuestClipboardEntry | null =>
	current ? { path: current.paths[0], paths: [...current.paths], cut: current.cut } : null;

export const guestClipboardSet = (entry: GuestClipboardEntry | null, publish = true): void => {
	if (entry) {
		const paths = [
			...new Set((entry.paths?.length ? entry.paths : [entry.path]).map((path) => fs.resolvePath(path))),
		];
		if (paths.some((path) => path === '/')) throw new Error('Cannot copy or move the guest root directory');
		if (
			paths.some((path, index) =>
				paths.some((other, otherIndex) => index !== otherIndex && path.startsWith(other + '/'))
			)
		)
			throw new Error('Cannot copy both a folder and its descendant');
		current = { paths, cut: entry.cut === true };
	} else current = null;
	if (publish || clipboardStore.current('CLIPBOARD')?.owner.id === guestFileOwner) {
		clipboardPage.rememberFiles(current?.paths ?? [], current?.cut ?? false, publish);
	}
	window.dispatchEvent(new Event('vibeos:file-clipboard-changed'));
};

// Keep cross-app clipboard paths valid after a desktop or File Manager move.
// A deleted folder also invalidates any copied descendants it contained.
export const guestClipboardRemapPath = (from: string, to: string | null): void => {
	if (!current) return;
	const source = fs.resolvePath(from);
	const replacement = to === null ? null : fs.resolvePath(to);
	const paths = current.paths.flatMap((path) => {
		if (path !== source && !path.startsWith(source + '/')) return [path];
		return replacement === null ? [] : [replacement + path.slice(source.length)];
	});
	if (paths.length === current.paths.length && paths.every((path, index) => path === current!.paths[index])) return;
	guestClipboardSet(paths.length ? { path: paths[0], paths, cut: current.cut } : null, false);
};

// Drag-and-drop and the clipboard use the same guarded guest transfer path.
// A failed preflight makes no changes; a later failure keeps completed moves.
export const guestTransferPaths = async (
	paths: string[],
	destinationDirectory: string,
	move: boolean,
	onCompleted?: (from: string, to: string) => void,
	remapClipboard = true
): Promise<string[]> => {
	if (!paths.length) throw Error('No guest files selected for transfer');
	const sources = [...new Set(paths.map((path) => fs.resolvePath(path)))];
	if (sources.some((path) => path === '/')) throw Error('Cannot transfer the guest root directory');
	if (sources.some((path) => sources.some((other) => path !== other && path.startsWith(other + '/'))))
		throw Error('Cannot transfer both a folder and its descendant');
	const targetDir = fs.resolvePath(destinationDirectory);
	const info = await fs.stat(targetDir);
	if (!info.isDirectory()) throw new Error('Destination is not a directory: ' + targetDir);
	const moves = sources.map((path) => ({
		from: path,
		to: fs.resolvePath(path.slice(path.lastIndexOf('/') + 1), targetDir),
	}));
	const destinations = new Set<string>();
	const kernel = await getKernel();
	for (const { from, to } of moves) {
		if (from === to) throw new Error('Cannot paste a file over itself');
		if (to.startsWith(from + '/')) throw new Error('Cannot paste a folder into itself');
		if (destinations.has(to)) throw new Error('Multiple selected files have the same destination name');
		destinations.add(to);
		if (!(await kernel.fs.exists(from))) throw new Error('Source no longer exists: ' + from);
		if (await kernel.fs.exists(to)) throw new Error('EEXIST: destination already exists: ' + to);
	}
	const completed: string[] = [];
	try {
		for (const { from, to } of moves) {
			if (move) await fs.rename(from, to);
			else await fs.cp(from, to, { recursive: true, force: false, errorOnExist: true });
			completed.push(to);
			if (move && remapClipboard) guestClipboardRemapPath(from, to);
			onCompleted?.(from, to);
		}
	} finally {
		if (completed.length) window.dispatchEvent(new Event('vibeos:files-changed'));
	}
	return completed;
};

export const guestClipboardPasteMany = async (destinationDirectory: string): Promise<string[]> => {
	const entry = current;
	if (!entry) throw new Error('No copied or cut guest files to paste');
	let completedCount = 0;
	try {
		return await guestTransferPaths(
			entry.paths,
			destinationDirectory,
			entry.cut,
			() => {
				completedCount++;
			},
			false
		);
	} finally {
		if (entry.cut && current === entry && completedCount) {
			const remaining = entry.paths.slice(completedCount);
			guestClipboardSet(remaining.length ? { path: remaining[0], paths: remaining, cut: true } : null, false);
		}
	}
};

// Retain the original single-path return type for desktop callers.
export const guestClipboardPaste = async (destinationDirectory: string): Promise<string> => {
	const completed = await guestClipboardPasteMany(destinationDirectory);
	return completed[0];
};
