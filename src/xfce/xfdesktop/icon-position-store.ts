// xfdesktop src/xfdesktop-icon-position-configs.c, 37729c47.
// Copyright(c) 2024 Brian Tarricone.
// SPDX-License-Identifier: GPL-2.0-or-later
// save_icons, save_icons_idled, schedule_save, configs_load and configs_free.
import type { FileSystem } from '../../vgtk/platform/index.ts';
import { XfdesktopIconPositionConfigs, newPositionConfig, setIconPosition, type Geometry, type PositionConfig, type PositionLevel } from './icon-positions.ts';
import { gridGeometryForMetrics } from './icon-view.ts';
import { loadIconPositions, saveIconPositions } from './icon-position-yaml.ts';
import { readXfceRc } from './file-icons/xfce-rc.ts';

type PositionStoreFileSystem = FileSystem & {
	renameNoReplace?(from: string, to: string): Promise<void>;
};

export class IconPositionStore {
	readonly configs = new XfdesktopIconPositionConfigs(() => this.scheduleSave());
	private scheduledSave?: ReturnType<typeof setTimeout>;
	private queue = Promise.resolve();
	private dirty = false;

	constructor(private readonly fs: PositionStoreFileSystem, readonly path: string, private readonly reportError: (error: unknown) => void) {}

	async load(): Promise<void> {
		let source: Uint8Array;
		try {
			source = await this.fs.readFile(this.path);
		} catch (error) {
			// Absence is normal for a fresh profile, but don't overwrite on an
			// unexplained read error.
			if (isNotFound(error)) return;
			throw error;
		}
		try {
			this.configs.load(loadIconPositions(new TextDecoder().decode(source)));
		} catch (error) {
			this.configs.load([]);
			this.reportError(error);
			const stamp = new Date().toISOString();
			const backup = this.path.replace(/\.yaml$/, '.invalid-' + stamp + '.yaml');
			// The upstream manager moves the invalid file with G_FILE_COPY_NONE.
			// Do not fall back to a rename that could replace an existing backup.
			if (!this.fs.renameNoReplace) throw Error('Guest exclusive rename is unavailable');
			await this.fs.renameNoReplace(this.path, backup);
		}
	}

	scheduleSave(): void {
		this.dirty = true;
		if (this.scheduledSave !== undefined) return;
		this.scheduledSave = setTimeout(() => {
			this.scheduledSave = undefined;
			void this.save().catch(this.reportError);
		}, 1000);
	}

	// xfdesktop_icon_position_configs_save calls save_icons unconditionally.
	async save(): Promise<void> {
		this.dirty = false;
		const data = new TextEncoder().encode(saveIconPositions(this.configs.getConfigs()));
		const operation = this.queue.catch(() => {}).then(async () => {
			await this.fs.mkdir(this.path.slice(0, this.path.lastIndexOf('/')), true);
			await this.fs.writeFileAtomic(this.path, data);
		});
		this.queue = operation;
		try {
			await operation;
		} catch (error) {
			this.dirty = true;
			throw error;
		}
	}

	async dispose(): Promise<void> {
		const pending = this.scheduledSave !== undefined;
		clearTimeout(this.scheduledSave);
		this.scheduledSave = undefined;
		// configs_free flushes a pending save. Await any in-flight guest write
		// too, so disposal cannot race the atomic replacement.
		if (pending || this.dirty) await this.save();
		else await this.queue;
	}
}

function isNotFound(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	return (error as Error & { code?: string }).code === 'ENOENT' || error.name === 'NotFoundError' || /ENOENT|no such file|not found/i.test(error.message);
}

// xfdesktop src/xfdesktop-icon-position-migration.c, 37729c47.
// Copyright(c) 2024 Brian Tarricone.
const MIGRATED_MONITORS_PROP = '/desktop-icons/file-icons/migrated-4.19';

export interface MigrationChannel {
	getCached<T>(property: string, fallback: T): T | undefined;
	setProperty(property: string, value: string[]): Promise<unknown>;
}

function alreadyMigrated(channel: MigrationChannel, monitorId: string): boolean {
	return (channel.getCached<string[]>(MIGRATED_MONITORS_PROP, []) ?? []).includes(monitorId);
}

async function markMigrated(channel: MigrationChannel, monitorId: string): Promise<void> {
	const migratedIds = channel.getCached<string[]>(MIGRATED_MONITORS_PROP, []) ?? [];
	await channel.setProperty(MIGRATED_MONITORS_PROP, [...migratedIds, monitorId]);
}

export function getFullWorkareaGeom(workareas: readonly Geometry[]): Geometry | null {
	if (!workareas.length) return null;
	const total = { ...workareas[0] };
	for (const workarea of workareas.slice(1)) {
		const right = Math.max(total.x + total.width, workarea.x + workarea.width);
		const bottom = Math.max(total.y + total.height, workarea.y + workarea.height);
		total.x = Math.min(total.x, workarea.x);
		total.y = Math.min(total.y, workarea.y);
		total.width = right - total.x;
		total.height = bottom - total.y;
	}
	return total;
}

// xfce_rc_read_int_entry uses strtol with base 10, ignores endptr,
// falls back on ERANGE, and returns a gint (32-bit signed).
function rcInt(value: string | undefined): number {
	if (value === undefined) return -1;
	const prefix = /^[ \t\n\r\v\f]*([+-]?\d+)/.exec(value);
	const n = prefix ? BigInt(prefix[1]) : 0n;
	return n < -9223372036854775808n || n > 9223372036854775807n ? -1 : Number(BigInt.asIntN(32, n));
}

function readLegacyPositions(contents: Uint8Array, locale: string, language?: string): Map<string, { row: number; col: number }> {
	return new Map([...readXfceRc(contents, locale, language)].map(([id, fields]) =>
		[id, {row:rcInt(fields.get('row')), col:rcInt(fields.get('col'))}]));
}

export async function tryMigrateIconPositions(
	fs: Pick<FileSystem, 'stat' | 'readFile'>, channel: MigrationChannel,
	configDirs: readonly string[], monitorId: string, workarea: Geometry,
	workareas: readonly Geometry[], level: PositionLevel, slotSize: number, locale = 'C', language?: string,
): Promise<PositionConfig | null> {
	if (alreadyMigrated(channel, monitorId)) return null;
	const total = getFullWorkareaGeom(workareas);
	if (!total) return null;
	const geometry = gridGeometryForMetrics(total, workarea, slotSize);
	if (!geometry) return null;
	const { first, last } = geometry;

	// xfce_resource_lookup searches XDG config directories in order.
	const lookup = async (suffix: string) => {
		for (const dir of configDirs) {
			const path = dir + '/xfce4/desktop/icons.screen' + suffix + '.rc';
			try {
				const info = await fs.stat(path);
				if (!info.directory) return { path, mtime: info.mtime };
			} catch {
				// xfce_resource_lookup uses g_file_test: inaccessible paths
				// do not stop the search of the remaining resource dirs.
			}
		}
		return null;
	};
	let file = await lookup('0-' + total.width + 'x' + total.height);
	const file418 = await lookup('0-' + (total.width - 16) + 'x' + (total.height - 16));
	// A missing modification date is not the Unix epoch. Unknown dates
	// compare equal only to each other and precede known dates.
	if (file418 && (!file || (file418.mtime !== null
		&& (file.mtime === null || file418.mtime > file.mtime)))) file = file418;
	file ??= await lookup('0');
	file ??= await lookup('.latest');
	if (!file) return null;

	let contents: Uint8Array;
	try { contents = await fs.readFile(file.path); }
	catch { return null; } // xfce_rc_simple_open failed; do not mark migrated.
	const config = newPositionConfig(level);
	for (const [id, { row, col }] of readLegacyPositions(contents, locale, language)) {
		if (row >= first.row && row <= last.row && col >= first.col && col <= last.col) {
			setIconPosition(config, id, row - first.row, col - first.col);
		}
	}
	if (!config.iconPositions.size) return null;
	await markMigrated(channel, monitorId);
	return config;
}
