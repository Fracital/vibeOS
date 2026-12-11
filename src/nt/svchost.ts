// Windows NT Generic Service Host (svchost.exe).
// Groups shared DLL services into svchost.exe -k <Group> host processes with live
// Task Manager process records and per-service health and lifecycle hooks.

import type { NtProcessRecord } from './types';
import type { ScmServiceHostBridge, ServiceControlManager, ServiceRecord } from './services';

export type SvchostStandardGroup =
	| 'DcomLaunch'
	| 'netsvcs'
	| 'LocalService'
	| 'NetworkService'
	| 'LocalSystemNetworkRestricted';

export interface SvchostGroupProfile {
	group: string;
	accountName: string;
	accountSid: string;
	baseMemUsageKb: number;
	perServiceMemKb: number;
	description: string;
}

export const SVCHOST_DEFAULT_GROUPS: Record<SvchostStandardGroup, SvchostGroupProfile> = {
	DcomLaunch: {
		group: 'DcomLaunch',
		accountName: 'NT AUTHORITY\\SYSTEM',
		accountSid: 'S-1-5-18',
		baseMemUsageKb: 6840,
		perServiceMemKb: 1620,
		description: 'DCOM and Plug and Play core system host',
	},
	netsvcs: {
		group: 'netsvcs',
		accountName: 'NT AUTHORITY\\SYSTEM',
		accountSid: 'S-1-5-18',
		baseMemUsageKb: 9216,
		perServiceMemKb: 2048,
		description: 'System network, shell, theme, and scheduler services',
	},
	LocalService: {
		group: 'LocalService',
		accountName: 'NT AUTHORITY\\LOCAL SERVICE',
		accountSid: 'S-1-5-19',
		baseMemUsageKb: 5632,
		perServiceMemKb: 1480,
		description: 'LocalService privilege-reduced service host',
	},
	NetworkService: {
		group: 'NetworkService',
		accountName: 'NT AUTHORITY\\NETWORK SERVICE',
		accountSid: 'S-1-5-20',
		baseMemUsageKb: 6144,
		perServiceMemKb: 1536,
		description: 'NetworkService RPC, DNS, crypto, and workstation host',
	},
	LocalSystemNetworkRestricted: {
		group: 'LocalSystemNetworkRestricted',
		accountName: 'NT AUTHORITY\\SYSTEM',
		accountSid: 'S-1-5-18',
		baseMemUsageKb: 7168,
		perServiceMemKb: 1840,
		description: 'Network-restricted LocalSystem host (UxSms, SysMain)',
	},
};

export interface SvchostServiceHealth {
	serviceName: string;
	group: string;
	pid: number;
	dllPath: string;
	healthy: boolean;
	state: 'running' | 'paused' | 'stopped' | 'crashed';
	loadedAt: number;
	lastHeartbeatAt: number;
	restartCount: number;
	lastError: string | null;
}

export type SvchostEventType =
	| 'host-started'
	| 'host-stopped'
	| 'service-loaded'
	| 'service-unloaded'
	| 'service-paused'
	| 'service-continued'
	| 'service-health'
	| 'service-crashed';

export interface SvchostEvent {
	type: SvchostEventType;
	timestamp: number;
	group: string;
	pid: number;
	serviceName?: string;
	healthy?: boolean;
	detail?: string;
}

export type SvchostEventListener = (event: SvchostEvent) => void;

export interface SvchostHostInfo {
	pid: number;
	parentPid: number;
	group: string;
	imageName: 'svchost.exe';
	commandLine: string;
	accountName: string;
	accountSid: string;
	sessionId: number;
	sessionName: string;
	services: string[];
	memUsageKb: number;
	startedAt: number;
	state: 'running' | 'stopped';
}

export interface SvchostManagerOptions {
	systemRoot?: string;
	scmPid?: number;
	initialPid?: number;
	autoShutdownEmptyGroups?: boolean;
	pidAllocator?: (group: string, commandLine: string) => number;
}

export function extractSvchostGroup(binaryPathName: string): string | null {
	const match = /svchost\.exe\s+-k\s+([^\s"]+)/i.exec(binaryPathName);
	return match ? match[1] : null;
}

export class SvchostManager {
	private readonly systemRoot: string;
	private readonly scmPid: number;
	private readonly autoShutdownEmptyGroups: boolean;
	private readonly pidAllocator: (group: string, commandLine: string) => number;
	private nextPid: number;
	private readonly hostsByGroup = new Map<string, SvchostHostInfo>();
	private readonly hostsByPid = new Map<number, SvchostHostInfo>();
	private readonly serviceHealth = new Map<string, SvchostServiceHealth>();
	private readonly listeners = new Set<SvchostEventListener>();
	private readonly eventLog: SvchostEvent[] = [];

	constructor(options: SvchostManagerOptions = {}) {
		this.systemRoot = options.systemRoot ?? 'C:\\Windows';
		this.scmPid = options.scmPid ?? 488;
		this.nextPid = options.initialPid ?? 640;
		this.autoShutdownEmptyGroups = options.autoShutdownEmptyGroups ?? true;
		this.pidAllocator =
			options.pidAllocator ??
			(() => {
				const pid = this.nextPid;
				this.nextPid += 4;
				return pid;
			});
	}

	private getGroupProfile(group: string): SvchostGroupProfile {
		const exact = SVCHOST_DEFAULT_GROUPS[group as SvchostStandardGroup];
		if (exact) return exact;
		const lower = group.toLowerCase();
		for (const profile of Object.values(SVCHOST_DEFAULT_GROUPS)) {
			if (profile.group.toLowerCase() === lower) return profile;
		}
		return {
			group,
			accountName: 'NT AUTHORITY\\SYSTEM',
			accountSid: 'S-1-5-18',
			baseMemUsageKb: 5120,
			perServiceMemKb: 1280,
			description: `Custom svchost group (${group})`,
		};
	}

	private emit(event: SvchostEvent): void {
		this.eventLog.push(event);
		for (const listener of this.listeners) {
			listener(event);
		}
	}

	private recalcMemory(host: SvchostHostInfo): void {
		const profile = this.getGroupProfile(host.group);
		host.memUsageKb = profile.baseMemUsageKb + host.services.length * profile.perServiceMemKb;
	}

	onEvent(listener: SvchostEventListener): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	getEventLog(): SvchostEvent[] {
		return [...this.eventLog];
	}

	startGroup(group: string): SvchostHostInfo {
		const key = group.toLowerCase();
		const existing = this.hostsByGroup.get(key);
		if (existing && existing.state === 'running') return existing;

		const profile = this.getGroupProfile(group);
		const commandLine = `${this.systemRoot}\\System32\\svchost.exe -k ${profile.group}`;
		const pid = this.pidAllocator(profile.group, commandLine);
		const now = Date.now();
		const host: SvchostHostInfo = {
			pid,
			parentPid: this.scmPid,
			group: profile.group,
			imageName: 'svchost.exe',
			commandLine,
			accountName: profile.accountName,
			accountSid: profile.accountSid,
			sessionId: 0,
			sessionName: 'Services',
			services: [],
			memUsageKb: profile.baseMemUsageKb,
			startedAt: now,
			state: 'running',
		};
		this.hostsByGroup.set(key, host);
		this.hostsByPid.set(pid, host);
		this.emit({
			type: 'host-started',
			timestamp: now,
			group: host.group,
			pid: host.pid,
			detail: host.commandLine,
		});
		return host;
	}

	loadService(serviceName: string, group: string, dllPath?: string): SvchostHostInfo {
		const host = this.startGroup(group);
		const svcKey = serviceName.toLowerCase();
		const now = Date.now();

		if (!host.services.some((s) => s.toLowerCase() === svcKey)) {
			host.services.push(serviceName);
			this.recalcMemory(host);
		}

		const prev = this.serviceHealth.get(svcKey);
		const health: SvchostServiceHealth = {
			serviceName,
			group: host.group,
			pid: host.pid,
			dllPath: dllPath ?? `${this.systemRoot}\\System32\\${svcKey}.dll`,
			healthy: true,
			state: 'running',
			loadedAt: now,
			lastHeartbeatAt: now,
			restartCount: prev ? prev.restartCount + 1 : 0,
			lastError: null,
		};
		this.serviceHealth.set(svcKey, health);
		this.emit({
			type: 'service-loaded',
			timestamp: now,
			group: host.group,
			pid: host.pid,
			serviceName,
			healthy: true,
			detail: health.dllPath,
		});
		return host;
	}

	unloadService(serviceName: string): boolean {
		const svcKey = serviceName.toLowerCase();
		const health = this.serviceHealth.get(svcKey);
		if (!health) return false;
		const host = this.hostsByGroup.get(health.group.toLowerCase());
		const now = Date.now();

		health.state = 'stopped';
		if (host) {
			host.services = host.services.filter((s) => s.toLowerCase() !== svcKey);
			this.recalcMemory(host);
			this.emit({
				type: 'service-unloaded',
				timestamp: now,
				group: host.group,
				pid: host.pid,
				serviceName: health.serviceName,
			});
			if (this.autoShutdownEmptyGroups && host.services.length === 0) {
				this.stopGroup(host.group);
			}
		}
		return true;
	}

	stopGroup(group: string): boolean {
		const key = group.toLowerCase();
		const host = this.hostsByGroup.get(key);
		if (!host || host.state === 'stopped') return false;

		const now = Date.now();
		for (const svc of [...host.services]) {
			const h = this.serviceHealth.get(svc.toLowerCase());
			if (h) h.state = 'stopped';
		}
		host.services = [];
		host.state = 'stopped';
		this.hostsByGroup.delete(key);
		this.hostsByPid.delete(host.pid);
		this.emit({
			type: 'host-stopped',
			timestamp: now,
			group: host.group,
			pid: host.pid,
		});
		return true;
	}

	reportHealth(serviceName: string, healthy: boolean, detail?: string): SvchostServiceHealth | null {
		const health = this.serviceHealth.get(serviceName.toLowerCase());
		if (!health) return null;
		const now = Date.now();
		health.healthy = healthy;
		health.lastHeartbeatAt = now;
		if (!healthy) {
			health.state = 'crashed';
			health.lastError = detail ?? 'Service health check failed';
		} else if (health.state === 'crashed') {
			health.state = 'running';
			health.lastError = null;
		}
		this.emit({
			type: healthy ? 'service-health' : 'service-crashed',
			timestamp: now,
			group: health.group,
			pid: health.pid,
			serviceName: health.serviceName,
			healthy,
			detail,
		});
		return { ...health };
	}

	getServiceHealth(serviceName: string): SvchostServiceHealth | null {
		const h = this.serviceHealth.get(serviceName.toLowerCase());
		return h ? { ...h } : null;
	}

	listServiceHealth(): SvchostServiceHealth[] {
		return [...this.serviceHealth.values()].map((h) => ({ ...h }));
	}

	getHostByGroup(group: string): SvchostHostInfo | null {
		const host = this.hostsByGroup.get(group.toLowerCase());
		return host ? { ...host, services: [...host.services] } : null;
	}

	getHostByPid(pid: number): SvchostHostInfo | null {
		const host = this.hostsByPid.get(pid);
		return host ? { ...host, services: [...host.services] } : null;
	}

	listHosts(): SvchostHostInfo[] {
		return [...this.hostsByGroup.values()]
			.map((h) => ({ ...h, services: [...h.services] }))
			.sort((a, b) => a.pid - b.pid);
	}

	getTaskManagerProcesses(): NtProcessRecord[] {
		return this.listHosts().map((host) => ({
			pid: host.pid,
			parentPid: host.parentPid,
			imageName: host.imageName,
			commandLine: host.commandLine,
			sessionName: host.sessionName,
			sessionId: host.sessionId,
			memUsageKb: host.memUsageKb,
			exitCode: host.state === 'running' ? null : 0,
			startedAt: host.startedAt,
		}));
	}

	createScmBridge(): ScmServiceHostBridge {
		return {
			onServiceStarting: (record: ServiceRecord): number | void => {
				const group =
					record.config.svchostGroup ?? extractSvchostGroup(record.config.binaryPathName);
				if (!group) return undefined;
				const host = this.loadService(record.config.serviceName, group, record.config.serviceDll);
				return host.pid;
			},
			onServiceStopped: (record: ServiceRecord): void => {
				const group =
					record.config.svchostGroup ?? extractSvchostGroup(record.config.binaryPathName);
				if (!group) return;
				this.unloadService(record.config.serviceName);
			},
			onServicePaused: (record: ServiceRecord): void => {
				const h = this.serviceHealth.get(record.config.serviceName.toLowerCase());
				if (!h) return;
				h.state = 'paused';
				this.emit({
					type: 'service-paused',
					timestamp: Date.now(),
					group: h.group,
					pid: h.pid,
					serviceName: h.serviceName,
				});
			},
			onServiceContinued: (record: ServiceRecord): void => {
				const h = this.serviceHealth.get(record.config.serviceName.toLowerCase());
				if (!h) return;
				h.state = 'running';
				this.emit({
					type: 'service-continued',
					timestamp: Date.now(),
					group: h.group,
					pid: h.pid,
					serviceName: h.serviceName,
				});
			},
		};
	}

	attachToScm(scm: ServiceControlManager): void {
		scm.setHostBridge(this.createScmBridge());
	}
}
