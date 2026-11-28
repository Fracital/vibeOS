// xfdesktop src/xfdesktop-icon-position-configs.c, 37729c473382ac6bd406b5e0742d7558060e7d43.
// Copyright(c) 2024 Brian Tarricone, <brian@tarricone.org>
// SPDX-License-Identifier: GPL-2.0-or-later
// In-memory configuration selection, assignment and icon positions. The YAML
// event code (save_icons, the configs_load event loop, scalar_* and
// validate_*) is in icon-position-yaml.ts; file IO and the save timer are in
// icon-position-store.ts. The monitors and icon_positions tables are
// GStrHashTable so they iterate in GLib bucket order, as the wasm build saves.
import { GStrHashTable } from './ghash-table.ts';

export enum PositionLevel {
	Invalid = -1,
	Primary = 0,
	Secondary = 1,
	Other = 2,
}

export interface Geometry {
	x: number;
	y: number;
	width: number;
	height: number;
}

// XfdesktopIconPositionMonitor
export interface PositionMonitor {
	displayName: string;
	geometry: Geometry;
}

// The XfwMonitor fields the configs read: identifier, description (as
// displayName) and logical geometry.
export interface Monitor extends PositionMonitor {
	id: string;
}

// XfdesktopIconPosition: row and col are guint, last_seen guint64.
export interface IconPosition {
	row: number;
	col: number;
	lastSeen: bigint;
}

// XfdesktopIconPositionConfig. level is a gint: configs_load stores any
// strtol result there, including values outside the enum.
export interface PositionConfig {
	level: PositionLevel;
	monitors: Map<string, PositionMonitor>;
	iconPositions: Map<string, IconPosition>;
}

// xfdesktop-icon-position-configs.c compare_configs_by_level
export function compareConfigsByLevel(a: PositionConfig, b: PositionConfig): number {
	// Sort descending; higher level should be sooner in the list. gint
	// arithmetic wraps for the out-of-range levels a file can hold.
	return (b.level - a.level) | 0;
}

// ABS on a gint: ABS(G_MININT) stays G_MININT.
function abs32(value: number): number {
	return value < 0 ? (-value | 0) : value;
}

// xfdesktop-icon-position-configs.c compare_candidates
export function compareCandidates(a: PositionConfig, b: PositionConfig, desiredLevel: PositionLevel): number {
	if ((a.level === desiredLevel && b.level === desiredLevel) || a.level === b.level) return 0;
	if (a.level === desiredLevel) return -10;
	if (b.level === desiredLevel) return 10;
	return (abs32((a.level - desiredLevel) | 0) - abs32((b.level - desiredLevel) | 0)) | 0;
}

// GLib 2.86 glib/glist.c g_list_sort_real and g_list_sort_merge: the split
// and merge order decide the result when the comparison is not transitive
// (wrapped gint differences), so the merge sort is reproduced.
export function gListSort<T>(list: readonly T[], compare: (a: T, b: T) => number): T[] {
	if (list.length < 2) return [...list];
	const half = list.length >> 1;
	const l1 = gListSort(list.slice(0, half), compare);
	const l2 = gListSort(list.slice(half), compare);
	const merged: T[] = [];
	let i = 0;
	let j = 0;
	while (i < l1.length && j < l2.length) {
		if (compare(l1[i], l2[j]) <= 0) merged.push(l1[i++]);
		else merged.push(l2[j++]);
	}
	while (i < l1.length) merged.push(l1[i++]);
	while (j < l2.length) merged.push(l2[j++]);
	return merged;
}

// xfdesktop-icon-position-configs.c xfdesktop_icon_position_monitor_free:
// the monitor holds no resources beyond JS lifetime.

// xfdesktop-icon-position-configs.c xfdesktop_icon_position_config_new_internal
export function newInternal(level: PositionLevel): PositionConfig {
	if (level < PositionLevel.Invalid || level > PositionLevel.Other) throw new RangeError('Invalid level');
	return { level, monitors: new GStrHashTable<PositionMonitor>(), iconPositions: new GStrHashTable<IconPosition>() };
}

function rectangleEqual(a: Geometry, b: Geometry): boolean {
	return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

// g_list_insert_sorted walks while cmp(new, item) > 0 and inserts before
// the item where it stops, so a new config goes ahead of equal levels.
function insertSorted(list: PositionConfig[], config: PositionConfig): void {
	const index = list.findIndex(item => compareConfigsByLevel(config, item) <= 0);
	list.splice(index === -1 ? list.length : index, 0, config);
}

export class XfdesktopIconPositionConfigs {
	private configs: PositionConfig[] = [];
	private configToMonitor = new Map<PositionConfig, Monitor>();
	private scheduleSave: () => void;

	// xfdesktop-icon-position-configs.c xfdesktop_icon_position_configs_new;
	// the file and the save timer belong to IconPositionStore.
	constructor(scheduleSave: () => void) {
		this.scheduleSave = scheduleSave;
	}

	// The reset and final sort of configs_load around its event loop:
	// configs arrive in g_list_prepend order and are sorted stably.
	replaceAfterLoad(prepended: readonly PositionConfig[], sort: boolean): void {
		this.configToMonitor.clear();
		this.configs = sort ? gListSort(prepended, compareConfigsByLevel) : [...prepended];
	}

	// The reset at the start of configs_load, once the file opened.
	reset(): void {
		this.configToMonitor.clear();
		this.configs = [];
	}

	// Compatibility for callers that pass configs in file order.
	load(configs: readonly PositionConfig[]): void {
		this.replaceAfterLoad([...configs].reverse(), true);
	}

	getConfigs(): readonly PositionConfig[] {
		return this.configs;
	}

	// xfdesktop-icon-position-configs.c xfdesktop_icon_position_configs_lookup
	lookup(iconId: string): { monitor: Monitor; row: number; col: number } | null {
		let bestLevel: number = PositionLevel.Invalid;
		let bestMonitor: Monitor | undefined;
		let bestPosition: IconPosition | undefined;
		for (const config of this.configs) {
			const configMonitor = this.configToMonitor.get(config);
			if (configMonitor) {
				const position = config.iconPositions.get(iconId);
				if (position && config.level > bestLevel) {
					bestLevel = config.level;
					bestMonitor = configMonitor;
					bestPosition = position;
				}
			}
		}
		if (bestLevel !== PositionLevel.Invalid) {
			// *row and *col are gint, so the guint UINT_MAX reads back as -1.
			return { monitor: bestMonitor!, row: bestPosition!.row | 0, col: bestPosition!.col | 0 };
		}
		return null;
	}

	// xfdesktop-icon-position-configs.c xfdesktop_icon_position_configs_remove_icon
	removeIcon(config: PositionConfig, iconId: string): void {
		if (config.iconPositions.delete(iconId)) this.scheduleSave();
	}

	// xfdesktop-icon-position-configs.c xfdesktop_icon_position_configs_remove_icon_from_all
	removeIconFromAll(iconId: string): void {
		for (const config of this.configs) this.removeIcon(config, iconId);
	}

	// xfdesktop-icon-position-configs.c xfdesktop_icon_position_configs_set_icon_position
	setIconPosition(config: PositionConfig, identifier: string, row: number, col: number, lastSeenTimestamp: bigint): void {
		let position = config.iconPositions.get(identifier);
		if (position === undefined) {
			position = { row: 0, col: 0, lastSeen: 0n };
			config.iconPositions.set(identifier, position);
		}
		position.row = row >>> 0;
		position.col = col >>> 0;
		position.lastSeen = BigInt.asUintN(64, lastSeenTimestamp);
		for (const aConfig of this.configs) {
			if (aConfig !== config && aConfig.level >= config.level) {
				aConfig.iconPositions.delete(identifier);
			}
		}
		this.scheduleSave();
	}

	// xfdesktop-icon-position-configs.c xfdesktop_icon_position_configs_add_monitor
	addMonitor(monitor: Monitor, level: PositionLevel): { config: PositionConfig | null; candidates: PositionConfig[] } {
		const monitorId = monitor.id;
		const geom = monitor.geometry;
		let bestConfig: PositionConfig | null = null;
		let candidates: PositionConfig[] = [];
		for (const config of this.configs) {
			if (!this.configToMonitor.has(config)) {
				if (config.monitors.has(monitorId)) {
					// The monitor ID matches an unused config: (almost) certainly right.
					bestConfig = config;
					break;
				}
				for (const posMonitor of config.monitors.values()) {
					if (posMonitor.geometry.width === geom.width && posMonitor.geometry.height === geom.height) {
						if (!candidates.includes(config)) candidates.unshift(config);
					}
				}
			}
		}
		if (bestConfig === null) {
			const nCandidates = candidates.length;
			if (nCandidates === 0) {
				// Leave it to the migration code; no new config here.
			} else if (nCandidates === 1) {
				bestConfig = candidates[0];
			} else {
				const sameGeomCandidates: PositionConfig[] = [];
				for (const config of candidates) {
					for (const posMonitor of config.monitors.values()) {
						if (rectangleEqual(geom, posMonitor.geometry)) {
							if (!sameGeomCandidates.includes(config)) sameGeomCandidates.unshift(config);
						}
					}
				}
				bestConfig = sameGeomCandidates[0] ?? null;
				if (sameGeomCandidates.length !== 1) bestConfig = null;
			}
		}
		if (bestConfig !== null) {
			this.assignMonitor(bestConfig, monitor);
			candidates = [];
			return { config: bestConfig, candidates };
		}
		candidates = gListSort(candidates, (a, b) => compareCandidates(a, b, level));
		return { config: null, candidates };
	}

	// xfdesktop-icon-position-configs.c xfdesktop_icon_position_configs_assign_monitor
	assignMonitor(config: PositionConfig, monitor: Monitor): void {
		const monitorId = monitor.id;
		if (!config.monitors.has(monitorId)) {
			config.monitors.set(monitorId, { displayName: monitor.displayName, geometry: { ...monitor.geometry } });
		}
		if (!this.configs.includes(config)) insertSorted(this.configs, config);
		this.configToMonitor.set(config, monitor);
		this.scheduleSave();
	}

	// xfdesktop-icon-position-configs.c xfdesktop_icon_position_configs_unassign_monitor;
	// config_to_monitor is a pointer-keyed table, so its order is not
	// reproducible and Map insertion order stands in for it.
	unassignMonitor(monitor: Monitor): void {
		for (const [config, aMonitor] of this.configToMonitor) {
			if (aMonitor === monitor) {
				this.configToMonitor.delete(config);
				break;
			}
		}
	}

	// xfdesktop-icon-position-configs.c xfdesktop_icon_position_configs_delete_config
	deleteConfig(config: PositionConfig): void {
		this.configToMonitor.delete(config);
		const index = this.configs.indexOf(config);
		if (index !== -1) this.configs.splice(index, 1);
		this.scheduleSave();
	}
}

// xfdesktop-icon-position-configs.c xfdesktop_icon_position_config_new
export function newPositionConfig(level: PositionLevel): PositionConfig {
	if (level < PositionLevel.Primary || level > PositionLevel.Other) throw new RangeError('Invalid level');
	return newInternal(level);
}

// xfdesktop-icon-position-configs.c _xfdesktop_icon_position_config_set_icon_position
export function setIconPosition(config: PositionConfig, identifier: string, row: number, col: number): void {
	let position = config.iconPositions.get(identifier);
	if (position === undefined) {
		position = { row: 0, col: 0, lastSeen: 0n };
		config.iconPositions.set(identifier, position);
	}
	position.row = row >>> 0;
	position.col = col >>> 0;
}

// xfdesktop-icon-position-configs.c xfdesktop_icon_position_config_get_monitor_display_names
export function getMonitorDisplayNames(config: PositionConfig): string[] {
	const displayNames: string[] = [];
	for (const posMonitor of config.monitors.values()) displayNames.push(posMonitor.displayName);
	return displayNames;
}

// xfdesktop-icon-position-configs.c xfdesktop_icon_position_config_free:
// the tables hold no resources beyond JS lifetime.

// SHA-1 (FIPS 180-1) for g_checksum_get_string(G_CHECKSUM_SHA1): lowercase hex.
export function sha1Hex(data: Uint8Array): string {
	const length = data.length;
	const padded = new Uint8Array(((length + 9 + 63) >> 6) << 6);
	padded.set(data);
	padded[length] = 0x80;
	const view = new DataView(padded.buffer);
	view.setUint32(padded.length - 8, Math.floor(length / 0x20000000));
	view.setUint32(padded.length - 4, (length * 8) >>> 0);
	let h0 = 0x67452301, h1 = 0xEFCDAB89, h2 = 0x98BADCFE, h3 = 0x10325476, h4 = 0xC3D2E1F0;
	const w = new Uint32Array(80);
	for (let offset = 0; offset < padded.length; offset += 64) {
		for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
		for (let i = 16; i < 80; i++) {
			const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
			w[i] = (x << 1) | (x >>> 31);
		}
		let a = h0, b = h1, c = h2, d = h3, e = h4;
		for (let i = 0; i < 80; i++) {
			const f = i < 20 ? (b & c) | (~b & d) : i < 40 ? b ^ c ^ d : i < 60 ? (b & c) | (b & d) | (c & d) : b ^ c ^ d;
			const k = i < 20 ? 0x5A827999 : i < 40 ? 0x6ED9EBA1 : i < 60 ? 0x8F1BBCDC : 0xCA62C1D6;
			const t = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) >>> 0;
			e = d;
			d = c;
			c = ((b << 30) | (b >>> 2)) >>> 0;
			b = a;
			a = t;
		}
		h0 = (h0 + a) >>> 0;
		h1 = (h1 + b) >>> 0;
		h2 = (h2 + c) >>> 0;
		h3 = (h3 + d) >>> 0;
		h4 = (h4 + e) >>> 0;
	}
	return [h0, h1, h2, h3, h4].map(h => h.toString(16).padStart(8, '0')).join('');
}

// libxfce4windowing 4.20.7 xfw-monitor.c _xfw_monitor_build_identifier.
// make+model+serial, falling back to the connector, hashed with SHA-1 the
// way the wasm XfwMonitor identifier is built.
export function xfwMonitorBuildIdentifier(make: string | null, model: string | null, serial: string | null, connector: string): string {
	const parts: string[] = [];
	if (make !== null) parts.push(make, '|');
	if (model !== null) parts.push(model, '|');
	if (serial !== null) parts.push(serial);
	if ((make === null && model === null) || serial === null) {
		if (make === null && model === null) parts.push('|');
		parts.push(connector);
	}
	return sha1Hex(new TextEncoder().encode(parts.join('')));
}

// libxfce4windowing xfw-monitor-broadway.c monitor_update and
// _xfw_monitor_broadway_refresh (vibeOS broadway patch): GDK's Broadway
// monitor reports manufacturer "browser" and model "0" (gdkdisplay-broadway.c),
// with no serial, on the made-up connector "Broadway-<index>". The geometry
// is the GdkMonitor logical geometry at the time the configs read it; GDK
// starts it at 0x0 until broadwayd's first screen-size message is dispatched.
export function xfwBroadwayMonitor(index: number, logical: Geometry): Monitor {
	const connector = 'Broadway-' + index;
	return {
		id: xfwMonitorBuildIdentifier('browser', '0', null, connector),
		displayName: 'Broadway browser page ' + index + ' (' + logical.width + 'x' + logical.height + ')',
		geometry: { x: logical.x, y: logical.y, width: logical.width, height: logical.height },
	};
}
