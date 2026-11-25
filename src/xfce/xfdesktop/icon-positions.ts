// xfdesktop src/xfdesktop-icon-position-configs.c, 37729c473382ac6bd406b5e0742d7558060e7d43.
// Copyright(c) 2024 Brian Tarricone, <brian@tarricone.org>
// SPDX-License-Identifier: GPL-2.0-or-later
// Partial port: in-memory configuration selection, assignment and icon positions.
// Persistence and YAML schema are in icon-position-store.ts and icon-position-yaml.ts.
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

export interface PositionMonitor {
	displayName: string;
	geometry: Geometry;
}

export interface Monitor extends PositionMonitor {
	id: string;
}

export interface IconPosition {
	row: number;
	col: number;
	lastSeen: bigint;
}

export interface PositionConfig {
	level: PositionLevel;
	monitors: Map<string, PositionMonitor>;
	iconPositions: Map<string, IconPosition>;
}

export function compareConfigsByLevel(a: PositionConfig, b: PositionConfig): number {
	return b.level - a.level;
}

export function compareCandidates(a: PositionConfig, b: PositionConfig, desiredLevel: PositionLevel): number {
	if ((a.level === desiredLevel && b.level === desiredLevel) || a.level === b.level) return 0;
	if (a.level === desiredLevel) return -10;
	if (b.level === desiredLevel) return 10;
	return Math.abs(a.level - desiredLevel) - Math.abs(b.level - desiredLevel);
}

function newInternal(level: PositionLevel): PositionConfig {
	if (level < PositionLevel.Invalid || level > PositionLevel.Other) throw new RangeError('Invalid level');
	return { level, monitors: new Map(), iconPositions: new Map() };
}

function rectangleEqual(a: Geometry, b: Geometry): boolean {
	return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export class XfdesktopIconPositionConfigs {
	private configs: PositionConfig[] = [];
	private configToMonitor = new Map<PositionConfig, Monitor>();
	private scheduleSave: () => void;

	constructor(scheduleSave: () => void) {
		this.scheduleSave = scheduleSave;
	}

	// The decoder supplies validated configs in upstream parse order (prepended).
	load(configs: readonly PositionConfig[]): void {
		this.configToMonitor.clear();
		this.configs = [...configs].reverse().sort(compareConfigsByLevel);
	}

	getConfigs(): readonly PositionConfig[] {
		return this.configs;
	}

	lookup(iconId: string): { monitor: Monitor; row: number; col: number } | null {
		let bestLevel = PositionLevel.Invalid;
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
		if (bestMonitor && bestPosition) {
			return { monitor: bestMonitor, row: bestPosition.row, col: bestPosition.col };
		}
		return null;
	}

	removeIcon(config: PositionConfig, iconId: string): void {
		if (config.iconPositions.delete(iconId)) this.scheduleSave();
	}

	removeIconFromAll(iconId: string): void {
		for (const config of this.configs) this.removeIcon(config, iconId);
	}

	setIconPosition(config: PositionConfig, identifier: string, row: number, col: number, lastSeenTimestamp: bigint): void {
		config.iconPositions.set(identifier, { row, col, lastSeen: lastSeenTimestamp });
		for (const aConfig of this.configs) {
			if (aConfig !== config && aConfig.level >= config.level) {
				aConfig.iconPositions.delete(identifier);
			}
		}
		this.scheduleSave();
	}

	addMonitor(monitor: Monitor, level: PositionLevel): { config: PositionConfig | null; candidates: PositionConfig[] } {
		let bestConfig: PositionConfig | null = null;
		const candidates: PositionConfig[] = [];
		const geom = monitor.geometry;
		for (const config of this.configs) {
			if (!this.configToMonitor.has(config)) {
				if (config.monitors.has(monitor.id)) {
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
		if (!bestConfig) {
			if (candidates.length === 1) bestConfig = candidates[0];
			else if (candidates.length > 1) {
				const sameGeomCandidates: PositionConfig[] = [];
				for (const config of candidates) {
					for (const posMonitor of config.monitors.values()) {
						if (rectangleEqual(geom, posMonitor.geometry) && !sameGeomCandidates.includes(config)) {
							sameGeomCandidates.unshift(config);
						}
					}
				}
				if (sameGeomCandidates.length === 1) bestConfig = sameGeomCandidates[0];
			}
		}
		if (bestConfig) {
			this.assignMonitor(bestConfig, monitor);
			return { config: bestConfig, candidates: [] };
		}
		candidates.sort((a, b) => compareCandidates(a, b, level));
		return { config: null, candidates };
	}

	assignMonitor(config: PositionConfig, monitor: Monitor): void {
		if (!config.monitors.has(monitor.id)) {
			config.monitors.set(monitor.id, { displayName: monitor.displayName, geometry: { ...monitor.geometry } });
		}
		if (!this.configs.includes(config)) {
			// g_list_insert_sorted inserts before an equal item.
			const index = this.configs.findIndex((item) => compareConfigsByLevel(config, item) <= 0);
			this.configs.splice(index === -1 ? this.configs.length : index, 0, config);
		}
		this.configToMonitor.set(config, monitor);
		this.scheduleSave();
	}

	unassignMonitor(monitor: Monitor): void {
		for (const [config, aMonitor] of this.configToMonitor) {
			if (aMonitor === monitor) {
				this.configToMonitor.delete(config);
				break;
			}
		}
	}

	deleteConfig(config: PositionConfig): void {
		this.configToMonitor.delete(config);
		const index = this.configs.indexOf(config);
		if (index !== -1) this.configs.splice(index, 1);
		this.scheduleSave();
	}
}

export function newPositionConfig(level: PositionLevel): PositionConfig {
	if (level < PositionLevel.Primary || level > PositionLevel.Other) throw new RangeError('Invalid level');
	return newInternal(level);
}

export function setIconPosition(config: PositionConfig, identifier: string, row: number, col: number): void {
	const old = config.iconPositions.get(identifier);
	config.iconPositions.set(identifier, { row, col, lastSeen: old?.lastSeen ?? 0n });
}

export function getMonitorDisplayNames(config: PositionConfig): string[] {
	return Array.from(config.monitors.values(), (monitor) => monitor.displayName);
}
