// The WM publishes the effective XDG launcher id, not a guessed application
// name. The same identity is used by the native shell and the window list.
import type { DesktopEntry } from './desktopEntry';

export interface WindowApplicationIdentity {
	/** Exact effective XDG desktop file id, with or without .desktop. */
	desktopId?: string;
	/** Actual executable, not a window title or native port id. */
	program?: string;
}

export const desktopClassId = (id: string | undefined): string => {
	if (!id || /[\\/\u0000-\u001f\u007f]/.test(id)) return '';
	return id.endsWith('.desktop') ? id.slice(0, -'.desktop'.length) : id;
};

const basename = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

// A caller that knows the launching .desktop file supplies it explicitly.
// For a direct executable invocation only a unique effective entry is
// evidence of identity: multiple launchers can run the same program.
export const resolveWindowApplication = (
	metadata: WindowApplicationIdentity,
	launchId: string,
	entries: ReadonlyMap<string, DesktopEntry>,
): { desktopId: string; entry?: DesktopEntry } => {
	const known = desktopClassId(metadata.desktopId) || desktopClassId(launchId);
	if (known) {
		const entry = entries.get(known + '.desktop');
		return { desktopId: known, ...(entry && !entry.hidden && entry.type === 'Application' ? { entry } : {}) };
	}
	const program = metadata.program ? basename(metadata.program) : '';
	if (!program) return { desktopId: '' };
	const matching = [...entries.values()].filter(entry =>
		entry.type === 'Application' && !entry.hidden && entry.argv?.[0] && basename(entry.argv[0]) === program);
	if (matching.length !== 1) return { desktopId: '' };
	return { desktopId: desktopClassId(matching[0].id), entry: matching[0] };
};
