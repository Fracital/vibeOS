// Persistent guest Trash, modeled on the freedesktop.org Trash/files and
// Trash/info layout. These are OPFS guest paths, not the host OS trash.
import * as fs from './fsPromises';
import { getKernel } from './kernel';

export const trashRoot = '/home/user/.local/share/Trash';
export const trashFiles = trashRoot + '/files';
const trashInfo = trashRoot + '/info';

const exists = async (path: string): Promise<boolean> => (await getKernel()).fs.exists(path);
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const underTrash = (path: string): boolean => path === trashRoot || path.startsWith(trashRoot + '/');
const encodedPath = (path: string): string => path.split('/').map(encodeURIComponent).join('/');
const deletionDate = (): string => {
	const now = new Date();
	const pad = (value: number): string => String(value).padStart(2, '0');
	return (
		now.getFullYear() +
		'-' +
		pad(now.getMonth() + 1) +
		'-' +
		pad(now.getDate()) +
		'T' +
		pad(now.getHours()) +
		':' +
		pad(now.getMinutes()) +
		':' +
		pad(now.getSeconds())
	);
};

export const ensureTrash = async (): Promise<void> => {
	await fs.mkdir(trashFiles, { recursive: true });
	await fs.mkdir(trashInfo, { recursive: true });
};

export const isTrashedEntry = (path: string): boolean => fs.resolvePath('..', path) === trashFiles;
export const isInsideTrash = (path: string): boolean => path === trashFiles || path.startsWith(trashFiles + '/');

const infoPath = (name: string): string => fs.resolvePath(name + '.trashinfo', trashInfo);
export const trashOriginalPath = async (path: string): Promise<string | null> => {
	if (!isTrashedEntry(path)) return null;
	try {
		const content = await fs.readFile(infoPath(nameOf(path)), 'utf8');
		if (!content.startsWith('[Trash Info]\n')) return null;
		const encoded = content.match(/^Path=(.*)$/m)?.[1];
		if (encoded === undefined) return null;
		const original = decodeURIComponent(encoded);
		if (!original.startsWith('/') || original.includes('\0') || original.length > 4096) return null;
		const normalized = fs.resolvePath(original);
		if (normalized !== original || normalized === '/' || underTrash(normalized)) return null;
		return original;
	} catch {
		return null;
	}
};

export const moveToTrash = async (path: string): Promise<string> => {
	const original = fs.resolvePath(path);
	if (original === '/' || underTrash(original) || trashRoot.startsWith(original + '/'))
		throw Error('Cannot move this location to Trash');
	if (!(await exists(original))) throw Error('File does not exist: ' + original);
	await ensureTrash();
	for (let index = 0; index < 20; index++) {
		// Opaque names avoid splitting Unicode filenames or exceeding the
		// .trashinfo component length limit. They also prevent reuse of
		// deleted TFS metadata records. The UI reads the original name
		// from Path in the corresponding .trashinfo record.
		const candidate = 'item-' + crypto.randomUUID().replaceAll('-', '');
		const destination = fs.resolvePath(candidate, trashFiles);
		const metadata = infoPath(candidate);
		if ((await exists(destination)) || (await exists(metadata))) continue;
		await fs.writeFile(
			metadata,
			'[Trash Info]\nPath=' + encodedPath(original) + '\nDeletionDate=' + deletionDate() + '\n',
			{ flag: 'wx' }
		);
		try {
			await fs.rename(original, destination);
			return destination;
		} catch (error) {
			await fs.rm(metadata, { force: true });
			throw error;
		}
	}
	throw Error('Trash contains too many files with this name');
};

export const restoreFromTrash = async (path: string): Promise<string> => {
	const stored = fs.resolvePath(path);
	if (!isTrashedEntry(stored)) throw Error('Only files at the top level of Trash can be restored');
	const original = await trashOriginalPath(stored);
	if (!original) throw Error('This item has no valid original location');
	if (await exists(original)) throw Error('Cannot restore: a file already exists at ' + original);
	if (!(await exists(fs.resolvePath('..', original))))
		throw Error('Cannot restore: the original parent directory no longer exists');
	await fs.rename(stored, original);
	await fs.rm(infoPath(nameOf(stored)), { force: true });
	return original;
};

export const permanentlyDeleteTrashed = async (path: string): Promise<void> => {
	const stored = fs.resolvePath(path);
	if (!isTrashedEntry(stored)) throw Error('Not a top-level Trash entry');
	await fs.rm(stored, { recursive: true });
	await fs.rm(infoPath(nameOf(stored)), { force: true });
};

export const emptyTrash = async (): Promise<number> => {
	await ensureTrash();
	const items = await fs.readdir(trashFiles);
	for (const item of items) await permanentlyDeleteTrashed(fs.resolvePath(item, trashFiles));
	// A crash between metadata creation and moving a file can leave orphan info.
	for (const item of await fs.readdir(trashInfo))
		if (item.endsWith('.trashinfo')) await fs.rm(fs.resolvePath(item, trashInfo));
	return items.length;
};
