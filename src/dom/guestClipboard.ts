// In-session file clipboard shared by the vibeOS desktop and File Manager.
// File operations retain guest paths; the shared selection also offers their text and URIs.
import * as fs from './fsPromises';
import { getKernel } from './kernel';
import { clipboardPage, guestFileOwner } from './clipboardPage';
import { clipboardStore, type SelectionClaim } from './clipboardStore';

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
let currentClaim: SelectionClaim | null = null;

const changed = (): void => {
	if (typeof window !== 'undefined') window.dispatchEvent(new Event('vibeos:file-clipboard-changed'));
};

export const guestClipboardGet = (): GuestClipboardEntry | null =>
	current && currentClaim === clipboardStore.current('CLIPBOARD')
		? { path: current.paths[0], paths: [...current.paths], cut: current.cut }
		: null;

// Native worker clients use the same selection claim, including a generation
// token. Reading and clearing are synchronous on the page, so an older cut
// operation cannot clear another clipboard owner.
export const guestClipboardGetRevisioned = (): {paths:string[];cut:boolean;revision:number}|null =>
	current && currentClaim && currentClaim === clipboardStore.current('CLIPBOARD')
		? {paths:[...current.paths],cut:current.cut,revision:currentClaim.generation}
		: null;
export const guestClipboardClearIfOwned = (revision:number|string): void => {
	if(current?.cut && currentClaim && currentClaim.owner.id===guestFileOwner && currentClaim.generation===revision &&
		currentClaim === clipboardStore.current('CLIPBOARD'))
		guestClipboardSet(null,false);
};

// Only local file URIs, never arbitrary copied text or remote URLs, can
// become guest file operations. Preserve the GNOME cut/copy marker.
const parseGuestFiles = (value: string, gnome: boolean): StoredGuestClipboard | null => {
	const lines = value.replace(/\0+$/, '').split(/\r?\n/);
	const operation = gnome ? lines.shift() : 'copy';
	if (operation !== 'copy' && operation !== 'cut') return null;
	const paths: string[] = [];
	for (const line of lines) {
		if (!line || line.startsWith('#')) continue;
		try {
			const url = new URL(line);
			if (url.protocol !== 'file:' || url.host || url.search || url.hash) return null;
			const path = fs.resolvePath(decodeURIComponent(url.pathname));
			if (path === '/' || path.includes('\0')) return null;
			if (!paths.includes(path)) paths.push(path);
		} catch {
			return null;
		}
	}
	if (!paths.length || paths.some((path) => paths.some((other) => path !== other && path.startsWith(other + '/')))) return null;
	return { paths, cut: operation === 'cut' };
};

const observeFiles = async (claim: SelectionClaim): Promise<void> => {
	const targets = claim.owner.targets ?? (await clipboardStore.convert('CLIPBOARD', 'TARGETS', claim))?.atoms ?? [];
	if (clipboardStore.current('CLIPBOARD') !== claim) return;
	for (const target of ['x-special/gnome-copied-files', 'text/uri-list']) {
		if (!targets.includes(target)) continue;
		const data = await clipboardStore.convert('CLIPBOARD', target, claim);
		if (clipboardStore.current('CLIPBOARD') !== claim) return;
		if (!data || data.format !== 8) continue;
		const entry = parseGuestFiles(new TextDecoder().decode(data.bytes), target === 'x-special/gnome-copied-files');
		if (!entry) continue;
		current = entry;
		currentClaim = claim;
		changed();
		return;
	}
};

clipboardStore.subscribe((selection, claim) => {
	if (selection !== 'CLIPBOARD') return;
	// Local file operations set their own synchronous state below.
	if (claim?.owner.id === guestFileOwner) return;
	current = null;
	currentClaim = null;
	changed();
	if (claim) void observeFiles(claim);
});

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
	const previous = currentClaim;
	if (publish || (previous && previous === clipboardStore.current('CLIPBOARD'))) {
		if (current) {
			// A successful partial cut/remap consumes the old remote selection.
			// Publish the remaining paths as a local owner without an OS write.
			clipboardPage.rememberFiles(current.paths, current.cut, publish);
			currentClaim = clipboardStore.current('CLIPBOARD');
		} else if (previous) {
			clipboardStore.release('CLIPBOARD', previous.owner.id, previous.generation);
			currentClaim = null;
		}
	}
	changed();
};

// Keep cross-app clipboard paths valid after a desktop or File Manager move.
// A deleted folder also invalidates any copied descendants it contained.
export const guestClipboardRemapPath = (from: string, to: string | null): void => {
	if (!current || currentClaim !== clipboardStore.current('CLIPBOARD')) return;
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
	const entry = currentClaim === clipboardStore.current('CLIPBOARD') ? current : null;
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
