// xfce4-session/xfsm-chooser.c and xfsm-manager.c:668-785, f6e8535b.
// The UI is separate from this worker-side response state machine.
import type { IconLookup, ThumbnailService } from '../../vgtk/platform/types';
import type { SavedSession } from './xfsm-session-store.ts';
export interface ChooserRow { name: string; atime: number; preview: string }
export type ChooserResult = { kind: 'load' | 'new'; name: string } | { kind: 'logout' };

export class XfsmChooser {
	private readonly rows: ChooserRow[];
	private readonly releases: string[] = [];
	private readonly thumbnails: Pick<ThumbnailService, 'release'>;
	mode: 'choose' | 'new' | 'done' = 'choose';
	selected?: string;
	result?: ChooserResult;
	constructor(rows: ChooserRow[], thumbnails: Pick<ThumbnailService, 'release'>, releases: string[] = []) {
		this.rows = rows;
		this.thumbnails = thumbnails;
		this.releases = releases;
	}

	static async create(sessions: SavedSession[], thumbnails: ThumbnailService, icons: IconLookup, scale: number): Promise<XfsmChooser> {
		const fallback = await icons.lookup('xfce4-logo', 64, scale);
		const releases: string[] = [];
		const rows: ChooserRow[] = [];
		try {
			for (const {name, atime, previewPath} of sessions) {
				const preview = await thumbnails.lookup(previewPath, 64, scale).catch(() => undefined);
				if (preview) releases.push(preview.releaseId);
				rows.push({name, atime, preview: preview?.url ?? fallback?.url ?? ''});
			}
			return new XfsmChooser(rows, thumbnails, releases);
		} catch (error) {
			for (const id of releases) thumbnails.release(id);
			throw error;
		}
	}

	model(): { mode: 'choose' | 'new' | 'done'; rows: ChooserRow[]; selected: string | undefined } {
		return { mode: this.mode, rows: this.rows.map(row => ({...row})), selected: this.selected };
	}
	select(name: string): void {
		if (this.mode === 'choose' && this.rows.some(row => row.name === name)) this.selected = name;
	}
	deleteSession(): void {
		if (this.mode !== 'choose' || this.selected === undefined) return;
		const i = this.rows.findIndex(row => row.name === this.selected);
		if (i >= 0) this.rows.splice(i, 1);
		// Upstream removes the group from a temporary GKeyFile and frees
		// it without writing: deletion is only in this chooser's list.
		this.selected = undefined;
	}
	start(): ChooserResult | undefined {
		if (this.mode !== 'choose' || this.selected === undefined) return;
		return this.finish({kind:'load', name:this.selected});
	}
	newSession(): void { if (this.mode === 'choose') this.mode = 'new'; }
	submitName(name: string): ChooserResult | undefined {
		if (this.mode !== 'new' || !name.length) return;
		return this.finish({kind:'new', name});
	}
	cancel(): ChooserResult | undefined {
		if (this.mode === 'new') { this.mode = 'choose'; return; }
		if (this.mode === 'choose') return this.finish({kind:'logout'});
	}
	private finish(result: ChooserResult): ChooserResult {
		this.result = result;
		this.mode = 'done';
		return result;
	}
	dispose(): void {
		for (const id of this.releases.splice(0)) this.thumbnails.release(id);
	}
}
