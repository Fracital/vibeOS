// xfdesktop src/xfdesktop-icon-position-configs.c, 37729c47.
// Copyright(c) 2024 Brian Tarricone.
// SPDX-License-Identifier: GPL-2.0-or-later
// save_icons, save_icons_idled, schedule_save, configs_load and configs_free.
import type { FileSystem } from '../../vgtk/platform/index.ts';
import { XfdesktopIconPositionConfigs, newPositionConfig, setIconPosition, type Geometry, type PositionConfig, type PositionLevel } from './icon-positions.ts';
import { gridGeometryForMetrics } from './icon-view.ts';
import { loadIconPositions, saveIconPositions } from './icon-position-yaml.ts';

export class IconPositionStore {
	readonly configs = new XfdesktopIconPositionConfigs(() => this.scheduleSave());
	private scheduledSave?: ReturnType<typeof setTimeout>;
	private queue = Promise.resolve();
	private dirty = false;

	constructor(private readonly fs: FileSystem, readonly path: string, private readonly reportError: (error: unknown) => void) {}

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
			this.reportError(error);
			const stamp = new Date().toISOString();
			const backup = this.path.replace(/\.yaml$/, '.invalid-' + stamp + '.yaml');
			await this.fs.rename(this.path, backup);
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

	async save(): Promise<void> {
		if (!this.dirty) return this.queue;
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
		clearTimeout(this.scheduledSave);
		this.scheduledSave = undefined;
		await this.save();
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

// XfceRc simple parser's subset used by the unlocalized row/col entries
// written by xfdesktop through 4.18. Section names may contain brackets.
function readLegacyPositions(contents: string): Map<string, { row: number; col: number }> {
	const groups = new Map<string, { row: number; col: number }>();
	let group: { row: number; col: number } | undefined;
	for (const original of contents.split('\n')) {
		const line = original.trimStart();
		if (!line || line.startsWith('#')) continue;
		if (line.startsWith('[')) {
			const end = line.lastIndexOf(']');
			if (end <= 0) continue;
			const name = line.slice(1, end);
			group = groups.get(name) ?? { row: -1, col: -1 };
			groups.set(name, group);
			continue;
		}
		const pair = /^(row|col)[ 	]*=[ 	]*(.*)$/.exec(line);
		if (!group || !pair) continue;
		// XfceRc uses strtol without checking endptr, then casts to gint.
		const prefix = /^[+-]?\d+/.exec(pair[2]);
		const value = prefix ? BigInt(prefix[0]) : 0n;
		group[pair[1] as 'row' | 'col'] = value < -9223372036854775808n || value > 9223372036854775807n
			? -1 : Number(BigInt.asIntN(32, value));
	}
	return groups;
}

export async function tryMigrateIconPositions(
	fs: Pick<FileSystem, 'stat' | 'readFile'>, channel: MigrationChannel,
	configDirs: readonly string[], monitorId: string, workarea: Geometry,
	workareas: readonly Geometry[], level: PositionLevel, slotSize: number,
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
			} catch (error) {
				if (!isNotFound(error)) throw error;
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

	const contents = new TextDecoder().decode(await fs.readFile(file.path));
	const config = newPositionConfig(level);
	for (const [id, { row, col }] of readLegacyPositions(contents)) {
		if (row >= first.row && row <= last.row && col >= first.col && col <= last.col) {
			setIconPosition(config, id, row - first.row, col - first.col);
		}
	}
	if (!config.iconPositions.size) return null;
	await markMigrated(channel, monitorId);
	return config;
}
