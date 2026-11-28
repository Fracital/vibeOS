// xfdesktop src/xfdesktop-icon-position-configs.c and
// src/xfdesktop-icon-position-migration.c, 37729c47.
// Copyright(c) 2024 Brian Tarricone.
// SPDX-License-Identifier: GPL-2.0-or-later
// The file half of XfdesktopIconPositionConfigs (configs->file, the save
// timer, the fopen and rename of save_icons and configs_load, configs_free),
// the invalid-file backup of xfdesktop_file_icon_manager_constructed, and
// the 4.18 rc migration. File IO goes through PlatformServices.fs.
import type { FileSystem } from '../../vgtk/platform/index.ts';
import { XfdesktopIconPositionConfigs, newPositionConfig, setIconPosition, type Geometry, type PositionConfig, type PositionLevel } from './icon-positions.ts';
import { gridGeometryForMetrics } from './icon-view.ts';
import { G_IO_ERROR_FAILED, G_IO_ERROR_NOT_FOUND, loadConfigsFromBytes, saveIcons, wasmStrtol, type GError } from './icon-position-yaml.ts';
import { readXfceRc } from './file-icons/xfce-rc.ts';

// xfdesktop-icon-position-configs.c SAVE_DELAY_S
const SAVE_DELAY_S = 1;

type PositionStoreFileSystem = Pick<FileSystem, 'readFile' | 'mkdir' | 'writeFileAtomic'> & Partial<Pick<FileSystem, 'stat'>> & {
	renameNoReplace?(from: string, to: string): Promise<void>;
};

class GIoError extends Error {
	constructor(readonly code: number, message: string) {
		super(message);
	}
}

function errorCode(error: unknown): string | undefined {
	return (error as { code?: string } | null)?.code;
}

function isNotFound(error: unknown): boolean {
	if (!(error instanceof Error)) return false;
	return errorCode(error) === 'ENOENT' || error.name === 'NotFoundError' || /ENOENT|no such file|not found/i.test(error.message);
}

// GLib 2.86 g_date_time_format_iso8601 of g_date_time_new_now_local: the
// fraction only when microseconds are nonzero, Z for a zero offset and
// %:::z (+hh or +hh:mm) otherwise.
export function formatIso8601(now: Date): string {
	const offset = -now.getTimezoneOffset();
	const local = new Date(now.getTime() + offset * 60000);
	const pad = (n: number, w = 2) => String(n).padStart(w, '0');
	let text = local.getUTCFullYear() + '-' + pad(local.getUTCMonth() + 1) + '-' + pad(local.getUTCDate())
		+ 'T' + pad(local.getUTCHours()) + ':' + pad(local.getUTCMinutes()) + ':' + pad(local.getUTCSeconds());
	const usec = local.getUTCMilliseconds() * 1000;
	if (usec !== 0) text += '.' + pad(usec, 6);
	if (offset === 0) return text + 'Z';
	const sign = offset < 0 ? '-' : '+';
	const hours = Math.trunc(Math.abs(offset) / 60);
	const minutes = Math.abs(offset) % 60;
	return text + sign + pad(hours) + (minutes ? ':' + pad(minutes) : '');
}

export class IconPositionStore {
	readonly configs = new XfdesktopIconPositionConfigs(() => this.scheduleSave());
	private scheduledSaveId?: ReturnType<typeof setTimeout>;
	private queue: Promise<void> = Promise.resolve();

	// path is g_file_peek_path(configs->file). message is g_message; the
	// C code logs these problems and shows no dialog.
	constructor(private readonly fs: PositionStoreFileSystem, readonly path: string,
		private readonly reportError: (error: unknown) => void,
		private readonly message: (text: string) => void = text => console.info('xfdesktop-Message: ' + text),
		private readonly now: () => Date = () => new Date()) {}

	// xfdesktop-icon-position-configs.c xfdesktop_icon_position_configs_load:
	// returns the gboolean and GError. A libyaml failure keeps the configs
	// parsed so far and still returns TRUE with the error set, as C does.
	async loadConfigs(): Promise<{ ok: boolean; error: GError | null }> {
		let source: Uint8Array;
		try {
			source = await this.fs.readFile(this.path);
		} catch (error) {
			const message = 'Failed to open \'' + this.path + '\': ' + (error instanceof Error ? error.message : String(error));
			return { ok: false, error: { code: isNotFound(error) ? G_IO_ERROR_NOT_FOUND : G_IO_ERROR_FAILED, message } };
		}
		this.configs.reset();
		const result = loadConfigsFromBytes(source, this.path);
		this.configs.replaceAfterLoad(result.configs, false);
		return { ok: result.ok, error: result.error };
	}

	// The load step of xfdesktop-file-icon-manager.c
	// xfdesktop_file_icon_manager_constructed: a missing file is silent,
	// anything else is logged and an existing file is moved aside with
	// G_FILE_COPY_NONE, so an existing backup is never replaced.
	async load(): Promise<void> {
		const { ok, error } = await this.loadConfigs();
		if (ok || error === null) return;
		if (error.code === G_IO_ERROR_NOT_FOUND) return;
		this.message('Unable to load icon positions: ' + error.message);
		let exists = true;
		if (this.fs.stat) {
			try {
				await this.fs.stat(this.path);
			} catch {
				exists = false;
			}
		}
		if (!exists) return;
		const stamp = formatIso8601(this.now());
		const dir = this.path.slice(0, this.path.lastIndexOf('/'));
		const base = this.path.slice(this.path.lastIndexOf('/') + 1).replace(/\.yaml$/, '');
		const backupFileRelpath = 'xfce4/desktop/' + base + '.invalid-' + stamp + '.yaml';
		const backupFilePath = dir + '/' + base + '.invalid-' + stamp + '.yaml';
		this.message('Backing up invalid icon positions configuration file to ' + backupFileRelpath);
		// g_file_move (G_FILE_COPY_NONE) with a NULL GError: a move that fails
		// (an existing backup, no exclusive rename) is ignored and the load
		// goes on with what was parsed.
		try {
			await this.fs.renameNoReplace?.(this.path, backupFilePath);
		} catch {
			// ignored, as the C passes no GError
		}
	}

	// xfdesktop-icon-position-configs.c save_icons: the event bytes come from
	// icon-position-yaml.ts saveIcons. writeFileAtomic is the guest's
	// fopen(".new") + fclose + rename; mkdir stands in for the
	// xfce_resource_save_location(..., TRUE) that created the directory.
	private async saveIconsFile(): Promise<void> {
		const result = saveIcons(this.configs.getConfigs());
		if ('error' in result) throw new GIoError(result.error.code, result.error.message);
		const operation = this.queue.catch(() => {}).then(async () => {
			await this.fs.mkdir(this.path.slice(0, this.path.lastIndexOf('/')), true);
			try {
				await this.fs.writeFileAtomic(this.path, result.bytes);
			} catch (error) {
				throw new GIoError(G_IO_ERROR_FAILED, 'Failed to rename \'' + this.path + '.new\' to \'' + this.path + '\': '
					+ (error instanceof Error ? error.message : String(error)));
			}
		});
		this.queue = operation;
		await operation;
	}

	// xfdesktop-icon-position-configs.c save_icons_idled
	private async saveIconsIdled(): Promise<void> {
		this.scheduledSaveId = undefined;
		try {
			await this.saveIconsFile();
		} catch (error) {
			this.message('Failed to save desktop icon positions: ' + (error instanceof Error ? error.message : String(error)));
		}
	}

	// xfdesktop-icon-position-configs.c schedule_save; g_timeout_add_seconds
	// may fire up to a second early or late, setTimeout is exact.
	scheduleSave(): void {
		if (this.scheduledSaveId === undefined) {
			this.scheduledSaveId = setTimeout(() => void this.saveIconsIdled(), SAVE_DELAY_S * 1000);
		}
	}

	// xfdesktop-icon-position-configs.c xfdesktop_icon_position_configs_save
	async save(): Promise<void> {
		await this.saveIconsFile();
	}

	// xfdesktop-icon-position-configs.c xfdesktop_icon_position_configs_free:
	// a pending save is cancelled and run now. The in-flight guest write is
	// awaited so disposal cannot race the atomic replacement.
	async dispose(): Promise<void> {
		if (this.scheduledSaveId !== undefined) {
			clearTimeout(this.scheduledSaveId);
			this.scheduledSaveId = undefined;
			try {
				await this.saveIconsFile();
			} catch (error) {
				this.message('Failed to save desktop icon positions: ' + (error instanceof Error ? error.message : String(error)));
				this.reportError(error);
			}
		} else {
			await this.queue.catch(() => {});
		}
	}
}

// xfdesktop src/xfdesktop-icon-position-migration.c, 37729c47.
const MIGRATED_MONITORS_PROP = '/desktop-icons/file-icons/migrated-4.19';

export interface MigrationChannel {
	getCached<T>(property: string, fallback: T): T | undefined;
	setProperty(property: string, value: string[]): Promise<unknown>;
}

// xfdesktop-icon-position-migration.c already_migrated
function alreadyMigrated(channel: MigrationChannel, monitorId: string): boolean {
	const migratedIds = channel.getCached<string[] | null>(MIGRATED_MONITORS_PROP, null) ?? null;
	return migratedIds !== null && migratedIds.includes(monitorId);
}

// xfdesktop-icon-position-migration.c mark_migrated
async function markMigrated(channel: MigrationChannel, monitorId: string): Promise<void> {
	const migratedIds = channel.getCached<string[] | null>(MIGRATED_MONITORS_PROP, null) ?? null;
	await channel.setProperty(MIGRATED_MONITORS_PROP, [...(migratedIds ?? []), monitorId]);
}

// xfdesktop-icon-position-migration.c get_full_workarea_geom: the union
// (gdk_rectangle_union, which in GTK 3 ignores emptiness) of every
// monitor's work area, null with no monitors.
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

export interface IconViewGridGeometry {
	firstRow: number;
	firstCol: number;
	lastRow: number;
	lastCol: number;
}

// The dummy XfdesktopIconView get_icon_view_geometry builds: the worker's
// XfdesktopIconViewHandle.gridGeometryForMetrics (xfdesktop-icon-view-handle.ts)
// computes it on a view built from the mirrored style.
export interface MigrationIconView {
	gridGeometryForMetrics(totalWorkarea: Geometry, monitorWorkarea: Geometry): IconViewGridGeometry | null;
}

// xfdesktop-icon-position-migration.c get_icon_view_geometry
export function getIconViewGeometry(iconView: MigrationIconView, totalWorkarea: Geometry, monitorWorkarea: Geometry): IconViewGridGeometry | null {
	return iconView.gridGeometryForMetrics(totalWorkarea, monitorWorkarea);
}

// libxfce4util xfce-rc.c xfce_rc_read_int_entry with fallback -1: strtol
// base 10, endptr ignored, the fallback on any errno. The wasm32 long is 32
// bits, so values outside gint are ERANGE and fall back.
function rcInt(value: string | undefined): number {
	if (value === undefined) return -1;
	const { value: result, erange } = wasmStrtol(new TextEncoder().encode(value));
	return erange ? -1 : result;
}

// setlocale(LC_MESSAGES, NULL) in the wasm xfdesktop after xfce_textdomain's
// setlocale(LC_ALL, ""): emscripten musl locale_map.c __get_locale takes
// LC_ALL, then LC_MESSAGES, then LANG, then C.UTF-8; a name of 24 or more
// bytes, with a '/', or starting with '.' becomes C.UTF-8; C, C.UTF-8 and
// POSIX are built in and report "C". XfceRc ignores "C" and "POSIX".
export function xfceRcLocaleFromEnv(env: Readonly<Record<string, string | undefined>>): { locale: string; language?: string } {
	let val = env.LC_ALL || env.LC_MESSAGES || env.LANG || 'C.UTF-8';
	if (val.startsWith('.') || val.includes('/') || new TextEncoder().encode(val).length > 23) val = 'C.UTF-8';
	const builtin = val === 'C' || val === 'C.UTF-8' || val === 'POSIX';
	return { locale: builtin ? 'C' : val, language: env.LANGUAGE };
}

function readLegacyPositions(contents: Uint8Array, locale: string, language?: string): Map<string, { row: number; col: number }> {
	return new Map([...readXfceRc(contents, locale, language)].map(([id, fields]) =>
		[id, { row: rcInt(fields.get('row')), col: rcInt(fields.get('col')) }]));
}

export interface MigrationFileSystem {
	stat: FileSystem['stat'];
	readFile: FileSystem['readFile'];
}

// xfdesktop-icon-position-migration.c xfdesktop_icon_positions_try_migrate.
// configDirs are the XFCE_RESOURCE_CONFIG dirs (XDG_CONFIG_HOME, then
// XDG_CONFIG_DIRS); screenWorkareas are the xfw_screen_get_monitors work areas.
export async function xfdesktopIconPositionsTryMigrate(
	fs: MigrationFileSystem, channel: MigrationChannel, configDirs: readonly string[],
	monitor: { id: string; workarea: Geometry }, screenWorkareas: readonly Geometry[], level: PositionLevel,
	iconView: MigrationIconView, rcLocale: { locale: string; language?: string } = { locale: 'C' },
): Promise<PositionConfig | null> {
	let config: PositionConfig | null = null;
	const workarea = monitor.workarea;
	if (alreadyMigrated(channel, monitor.id)) return null;
	const totalWorkarea = getFullWorkareaGeom(screenWorkareas);
	if (!totalWorkarea) return null;
	const grid = getIconViewGeometry(iconView, totalWorkarea, workarea);
	if (!grid) return null;
	const { firstRow, firstCol, lastRow, lastCol } = grid;

	// xfce_resource_lookup: the first regular file in the config dirs.
	const lookup = async (relpath: string) => {
		for (const dir of configDirs) {
			const path = dir + '/' + relpath;
			try {
				const info = await fs.stat(path);
				if (!info.directory) return { path, mtime: info.mtime };
			} catch {
				// g_file_test failures do not stop the search.
			}
		}
		return null;
	};

	// xfdesktop 4.12 through 4.18 subtracted 2 * MIN_MARGIN from the work
	// area in the file name; when both names exist the newer one wins.
	const MIN_MARGIN = 8;
	let filename = await lookup('xfce4/desktop/icons.screen' + 0 + '-' + totalWorkarea.width + 'x' + totalWorkarea.height + '.rc');
	const filename418 = await lookup('xfce4/desktop/icons.screen' + 0 + '-' + (totalWorkarea.width - 2 * MIN_MARGIN) + 'x' + (totalWorkarea.height - 2 * MIN_MARGIN) + '.rc');
	if (filename !== null && filename418 !== null) {
		// g_date_time_compare(mtime_418, mtime) > 0. A missing modification
		// date compares equal only to another missing one and before any date.
		const mtime = filename.mtime, mtime418 = filename418.mtime;
		if (mtime418 !== null && (mtime === null || mtime418 > mtime)) filename = filename418;
	} else if (filename418 !== null) {
		filename = filename418;
	}
	if (filename === null) filename = await lookup('xfce4/desktop/icons.screen' + 0 + '.rc');
	if (filename === null) filename = await lookup('xfce4/desktop/icons.screen.latest.rc');

	if (filename !== null) {
		let contents: Uint8Array | null = null;
		try {
			contents = await fs.readFile(filename.path);
		} catch {
			// xfce_rc_simple_open returned NULL; nothing is marked migrated.
		}
		if (contents !== null) {
			config = newPositionConfig(level);
			let nicons = 0;
			for (const [group, { row, col }] of readLegacyPositions(contents, rcLocale.locale, rcLocale.language)) {
				if (row >= firstRow && row <= lastRow && col >= firstCol && col <= lastCol) {
					const monitorRow = row - firstRow;
					const monitorCol = col - firstCol;
					setIconPosition(config, group, monitorRow, monitorCol);
					nicons++;
				}
			}
			if (nicons === 0) config = null;
			else await markMigrated(channel, monitor.id);
		}
	}
	return config;
}

// Compatibility for the current worker: the icon view grid from a slot size.
export async function tryMigrateIconPositions(
	fs: MigrationFileSystem, channel: MigrationChannel,
	configDirs: readonly string[], monitorId: string, workarea: Geometry,
	workareas: readonly Geometry[], level: PositionLevel, slotSize: number, locale = 'C', language?: string,
): Promise<PositionConfig | null> {
	const iconView: MigrationIconView = {
		gridGeometryForMetrics(total, monitorWorkarea) {
			const geometry = gridGeometryForMetrics(total, monitorWorkarea, slotSize);
			return geometry && { firstRow: geometry.first.row, firstCol: geometry.first.col, lastRow: geometry.last.row, lastCol: geometry.last.col };
		},
	};
	return xfdesktopIconPositionsTryMigrate(fs, channel, configDirs, { id: monitorId, workarea }, workareas, level, iconView, { locale, language });
}
